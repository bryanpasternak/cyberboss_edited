using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using Microsoft.Xna.Framework;
using StardewModdingAPI;
using StardewValley;
using StardewValley.Monsters;
using StardewValley.Menus;
using StardewValley.TerrainFeatures;
using StardewValley.Tools;

namespace NagiBridge;

internal enum CompanionWorkKind
{
    None,
    Chopping,
    Mining,
    Fishing
}

internal enum CompanionFishingMode
{
    Native,
    Experimental
}

/// <summary>
/// Gives the companion farmhand a small local work radius around the host.
/// Repeated tool work stays in the deterministic game body; Cyberboss still
/// owns conversation and explicit high-level choices.
/// </summary>
internal sealed class CompanionWorkmate
{
    private static readonly MethodInfo? CalculateBiteTimeMethod = typeof(FishingRod)
        .GetMethod("calculateTimeUntilFishingBite",
            BindingFlags.Instance | BindingFlags.NonPublic);
    private static readonly Point[] AdjacentOffsets =
    {
        new(0, 1), new(-1, 0), new(1, 0), new(0, -1)
    };

    private readonly IMonitor _monitor;
    private readonly float _workRadius;
    private readonly float _cancelDistance;
    private readonly float _movementSpeedMultiplier;
    private readonly TimeSpan _gestureWindow;
    private readonly Dictionary<CompanionWorkKind, DateTime> _lastGestureAt = new();
    private readonly Dictionary<CompanionWorkKind, int> _gestureCounts = new();
    private readonly Dictionary<CompanionWorkKind, Point> _lastHostTargets = new();
    private readonly HashSet<(Point Stand, int Distance)> _failedFishingAttempts = new();

    private CompanionWorkKind _requestedKind;
    private CompanionFishingMode _requestedFishingMode = CompanionFishingMode.Native;
    private CompanionFishingMode _activeFishingMode = CompanionFishingMode.Native;
    private bool _stopRequested;
    private Point? _targetTile;
    private Point? _standTile;
    private int _actionCooldownTicks;
    private int _noTargetTicks;
    private int _guardReplanTicks;
    private bool _guarding;
    private bool _pendingReturnHeart;
    private bool _fishbotEnabledByWorkmate;
    private long _fishCaughtBefore;
    private DateTime _fishingStartedAtUtc;
    private int _fishingPhase;
    private int _fishingPhaseTicks;
    private int _nibbleTicks;
    private int _bobberBarTicks;
    private int _postCatchTicks;
    private int _postCatchStableTicks;
    private bool _forcedFishingStart;
    private int _nativeFishingIdleTicks;
    private int _fishingSettleTicks;
    private int _fishingStateAttempts;
    private int _fishingDoFunctionCalls;
    private bool _lastDoFunctionFishingAfter;

    public CompanionWorkmate(IMonitor monitor, bool enabled, float workRadius = 8f,
        float cancelDistance = 10f, float movementSpeedMultiplier = 1.35f,
        float gestureWindowSeconds = 3f)
    {
        _monitor = monitor;
        Enabled = enabled;
        _workRadius = Math.Clamp(workRadius, 3f, 20f);
        _cancelDistance = Math.Max(_workRadius + 1f, Math.Clamp(cancelDistance, 4f, 30f));
        _movementSpeedMultiplier = Math.Clamp(movementSpeedMultiplier, 1f, 2.5f);
        _gestureWindow = TimeSpan.FromSeconds(Math.Clamp(gestureWindowSeconds, 1f, 10f));
    }

    public bool Enabled { get; set; }
    public CompanionWorkKind ActiveKind { get; private set; }
    public bool ControlsMovement => ActiveKind != CompanionWorkKind.None || _guarding;
    public float MovementSpeedMultiplier => ControlsMovement ? _movementSpeedMultiplier : 1f;
    public int CompletedTargets { get; private set; }

    public void RecordHostAction(string kind, string locationName, int x, int y)
    {
        if (!Enabled)
            return;
        var hostLocation = Game1.MasterPlayer?.currentLocation?.NameOrUniqueName;
        if (!string.IsNullOrWhiteSpace(hostLocation)
            && !string.Equals(hostLocation, locationName, StringComparison.Ordinal))
        {
            return;
        }
        var parsed = ParseKind(kind);
        if (parsed == CompanionWorkKind.None)
            return;

        _lastHostTargets[parsed] = new Point(x, y);
        if (parsed == CompanionWorkKind.Fishing)
        {
            if (ActiveKind != CompanionWorkKind.Fishing
                && _requestedKind != CompanionWorkKind.Fishing)
            {
                _requestedFishingMode = CompanionFishingMode.Native;
                _requestedKind = parsed;
            }
            return;
        }

        var now = DateTime.UtcNow;
        _lastGestureAt.TryGetValue(parsed, out var last);
        int count = now - last <= _gestureWindow
            ? _gestureCounts.GetValueOrDefault(parsed) + 1
            : 1;
        _lastGestureAt[parsed] = now;
        _gestureCounts[parsed] = count;
        if (count >= 2)
        {
            _gestureCounts[parsed] = 0;
            _requestedKind = parsed;
        }
    }

    public bool Request(string task)
    {
        var normalized = (task ?? "").Trim().ToLowerInvariant();
        if (normalized is "stop" or "cancel" or "follow")
        {
            _stopRequested = true;
            return true;
        }
        var parsed = ParseKind(normalized);
        if (parsed == CompanionWorkKind.None)
            return false;
        if (parsed == CompanionWorkKind.Fishing)
            _requestedFishingMode = CompanionFishingMode.Experimental;
        _requestedKind = parsed;
        return true;
    }

    public void Reset()
    {
        ActiveKind = CompanionWorkKind.None;
        _requestedKind = CompanionWorkKind.None;
        _requestedFishingMode = CompanionFishingMode.Native;
        _activeFishingMode = CompanionFishingMode.Native;
        _stopRequested = false;
        _targetTile = null;
        _standTile = null;
        _actionCooldownTicks = 0;
        _noTargetTicks = 0;
        _guardReplanTicks = 0;
        _guarding = false;
        _pendingReturnHeart = false;
        _fishbotEnabledByWorkmate = false;
        _fishingPhase = 0;
        _fishingPhaseTicks = 0;
        _nibbleTicks = 0;
        _bobberBarTicks = 0;
        _postCatchTicks = 0;
        _postCatchStableTicks = 0;
        _forcedFishingStart = false;
        _nativeFishingIdleTicks = 0;
        _fishingSettleTicks = 0;
        _fishingStateAttempts = 0;
        _fishingDoFunctionCalls = 0;
        _lastDoFunctionFishingAfter = false;
        _gestureCounts.Clear();
        _lastGestureAt.Clear();
        _lastHostTargets.Clear();
        _failedFishingAttempts.Clear();
    }

    public void Update(bool pathBusy, bool manualBusy,
        Func<GameLocation, Point, Point, Queue<Point>?> findPath,
        Action<Queue<Point>> startPath, Action clearMovement,
        Func<bool, bool> setFishbot, Action<int> showEmote)
    {
        if (!Context.IsWorldReady || Game1.player == null || Game1.MasterPlayer == null
            || Context.IsMainPlayer)
        {
            return;
        }

        var local = Game1.player;
        var host = Game1.MasterPlayer;
        if (!Enabled)
        {
            if (ControlsMovement || _fishbotEnabledByWorkmate)
                FinishTask(clearMovement, setFishbot, false);
            return;
        }

        if (_stopRequested)
        {
            _stopRequested = false;
            FinishTask(clearMovement, setFishbot, false);
        }
        if (_requestedKind != CompanionWorkKind.None)
        {
            StartTask(_requestedKind, clearMovement, setFishbot);
            _requestedKind = CompanionWorkKind.None;
        }

        TryShowReturnHeart(local, host, showEmote);

        if (local.currentLocation == null || host.currentLocation == null)
            return;
        bool sameLocation = string.Equals(local.currentLocation.NameOrUniqueName,
            host.currentLocation.NameOrUniqueName, StringComparison.Ordinal);
        double hostDistance = sameLocation
            ? Vector2.Distance(local.Tile, host.Tile)
            : double.PositiveInfinity;
        if (ActiveKind != CompanionWorkKind.None
            && (!sameLocation || hostDistance > _cancelDistance))
        {
            FinishTask(clearMovement, setFishbot, true);
            return;
        }

        if (ActiveKind != CompanionWorkKind.None || _guarding)
        {
            local.health = local.maxHealth;
            local.Stamina = local.MaxStamina;
        }
        bool fishingMenu = ActiveKind == CompanionWorkKind.Fishing
            && Game1.activeClickableMenu is BobberBar;
        if ((Game1.activeClickableMenu != null && !fishingMenu) || Game1.eventUp || manualBusy)
            return;
        if (_actionCooldownTicks > 0)
            _actionCooldownTicks--;

        if (sameLocation && TryGuardHost(local, host, pathBusy, findPath, startPath, clearMovement))
            return;

        if (_guarding)
        {
            _guarding = false;
            clearMovement();
            _targetTile = null;
            _standTile = null;
            pathBusy = false;
        }

        if (ActiveKind == CompanionWorkKind.None)
            return;
        if (ActiveKind == CompanionWorkKind.Fishing)
        {
            UpdateFishing(local, host, pathBusy, findPath,
                startPath, clearMovement, setFishbot);
            return;
        }
        if (_actionCooldownTicks > 0 || local.UsingTool)
            return;

        switch (ActiveKind)
        {
            case CompanionWorkKind.Chopping:
                UpdateResourceTask(local, host, true, pathBusy, findPath,
                    startPath, clearMovement, setFishbot);
                break;
            case CompanionWorkKind.Mining:
                UpdateResourceTask(local, host, false, pathBusy, findPath,
                    startPath, clearMovement, setFishbot);
                break;
        }
    }

    public object Snapshot()
    {
        var local = Game1.player;
        var rod = local?.CurrentTool as FishingRod;
        var target = _targetTile;
        return new
        {
            enabled = Enabled,
            active = ActiveKind.ToString().ToLowerInvariant(),
            controlsMovement = ControlsMovement,
            workRadius = _workRadius,
            cancelDistance = _cancelDistance,
            movementSpeedMultiplier = MovementSpeedMultiplier,
            target = _targetTile.HasValue ? new { x = _targetTile.Value.X, y = _targetTile.Value.Y } : null,
            completedTargets = CompletedTargets,
            pendingReturnHeart = _pendingReturnHeart,
            fishing = ActiveKind == CompanionWorkKind.Fishing ? new
            {
                mode = _activeFishingMode.ToString().ToLowerInvariant(),
                phase = _fishingPhase,
                phaseTicks = _fishingPhaseTicks,
                forcedStart = _forcedFishingStart,
                doFunctionCalls = _fishingDoFunctionCalls,
                doFunctionEnteredFishing = _lastDoFunctionFishingAfter,
                targetFishable = target.HasValue
                    && local?.currentLocation?.isTileFishable(target.Value.X, target.Value.Y) == true,
                locationCanFish = local?.currentLocation?.canFishHere() == true,
                rod = rod == null ? null : new
                {
                    rod.isTimingCast,
                    rod.isCasting,
                    rod.castedButBobberStillInAir,
                    rod.isFishing,
                    rod.isNibbling,
                    rod.pullingOutOfWater,
                    rod.fishCaught,
                    bobberX = rod.bobber.X,
                    bobberY = rod.bobber.Y
                },
                menu = Game1.activeClickableMenu?.GetType().Name
            } : null
        };
    }

    private void StartTask(CompanionWorkKind kind, Action clearMovement,
        Func<bool, bool> setFishbot)
    {
        if (_fishbotEnabledByWorkmate && kind != CompanionWorkKind.Fishing)
        {
            setFishbot(false);
            _fishbotEnabledByWorkmate = false;
        }
        clearMovement();
        ActiveKind = kind;
        if (kind == CompanionWorkKind.Fishing)
            _activeFishingMode = _requestedFishingMode;
        _targetTile = null;
        _standTile = null;
        _actionCooldownTicks = 0;
        _noTargetTicks = 0;
        CompletedTargets = 0;
        _fishingPhase = 0;
        _fishingPhaseTicks = 0;
        _nibbleTicks = 0;
        _bobberBarTicks = 0;
        _postCatchTicks = 0;
        _postCatchStableTicks = 0;
        _forcedFishingStart = false;
        _nativeFishingIdleTicks = 0;
        _fishingSettleTicks = 0;
        _fishingStateAttempts = 0;
        _failedFishingAttempts.Clear();
    }

    private void FinishTask(Action clearMovement, Func<bool, bool> setFishbot, bool showHeart)
    {
        if (ActiveKind == CompanionWorkKind.Fishing)
            StopNativeFishing();
        if (_fishbotEnabledByWorkmate)
            setFishbot(false);
        _fishbotEnabledByWorkmate = false;
        clearMovement();
        ActiveKind = CompanionWorkKind.None;
        _guarding = false;
        _targetTile = null;
        _standTile = null;
        _noTargetTicks = 0;
        _fishingPhase = 0;
        _fishingPhaseTicks = 0;
        _nibbleTicks = 0;
        _bobberBarTicks = 0;
        _postCatchTicks = 0;
        _postCatchStableTicks = 0;
        _forcedFishingStart = false;
        _nativeFishingIdleTicks = 0;
        _fishingSettleTicks = 0;
        _fishingStateAttempts = 0;
        _failedFishingAttempts.Clear();
        _pendingReturnHeart |= showHeart;
    }

    private void UpdateResourceTask(Farmer local, Farmer host, bool chopping,
        bool pathBusy, Func<GameLocation, Point, Point, Queue<Point>?> findPath,
        Action<Queue<Point>> startPath, Action clearMovement,
        Func<bool, bool> setFishbot)
    {
        var location = local.currentLocation;
        if (_targetTile.HasValue && !IsResourceTarget(location, _targetTile.Value, chopping, host))
        {
            CompletedTargets++;
            _targetTile = null;
            _standTile = null;
            clearMovement();
            pathBusy = false;
        }

        if (!_targetTile.HasValue)
        {
            var target = FindResourceTarget(local, host, chopping, findPath);
            if (target == null)
            {
                _noTargetTicks++;
                if (_noTargetTicks >= 30)
                    FinishTask(clearMovement, setFishbot, true);
                return;
            }
            _noTargetTicks = 0;
            _targetTile = target.Value.Target;
            _standTile = target.Value.Stand;
            if (target.Value.Path.Count > 0)
            {
                startPath(target.Value.Path);
                return;
            }
        }

        if (!_targetTile.HasValue || !_standTile.HasValue || pathBusy)
            return;
        if (local.TilePoint != _standTile.Value)
        {
            var path = findPath(location, local.TilePoint, _standTile.Value);
            if (path != null && path.Count > 0)
                startPath(path);
            else
            {
                _targetTile = null;
                _standTile = null;
            }
            return;
        }

        if (!SelectTool(local, chopping ? typeof(Axe) : typeof(Pickaxe)))
        {
            FinishTask(clearMovement, setFishbot, true);
            return;
        }
        if (!EnsureFacingTarget(local, _standTile.Value, _targetTile.Value))
        {
            _targetTile = null;
            _standTile = null;
            clearMovement();
            return;
        }
        local.BeginUsingTool();
        _actionCooldownTicks = 18;
    }

    private bool TryGuardHost(Farmer local, Farmer host, bool pathBusy,
        Func<GameLocation, Point, Point, Queue<Point>?> findPath,
        Action<Queue<Point>> startPath, Action clearMovement)
    {
        var monsters = host.currentLocation.characters.OfType<Monster>()
            .Where(monster => monster.Health > 0)
            .ToList();
        var threat = monsters
            .Where(monster => Vector2.Distance(monster.Tile, host.Tile) <= 4.5f)
            .OrderBy(monster => Vector2.Distance(monster.Tile, host.Tile))
            .FirstOrDefault()
            ?? monsters
                .Where(monster => Vector2.Distance(monster.Tile, local.Tile) <= 4.5f)
                .OrderBy(monster => Vector2.Distance(monster.Tile, local.Tile))
                .FirstOrDefault();
        if (threat == null || !SelectCombatWeapon(local))
            return false;

        _guarding = true;
        local.health = local.maxHealth;
        local.Stamina = local.MaxStamina;
        var target = threat.TilePoint;
        if (Vector2.Distance(local.Tile, threat.Tile) <= 1.5f)
        {
            clearMovement();
            if (!local.UsingTool && _actionCooldownTicks <= 0)
            {
                FaceToward(local, target);
                local.BeginUsingTool();
                _actionCooldownTicks = 12;
            }
            return true;
        }

        if (_guardReplanTicks > 0)
        {
            _guardReplanTicks--;
            return true;
        }
        _guardReplanTicks = 10;
        var approach = FindApproach(local.currentLocation, local.TilePoint, target, findPath);
        if (approach != null && approach.Value.Path.Count > 0)
            startPath(approach.Value.Path);
        return true;
    }

    private void UpdateFishing(Farmer local, Farmer host, bool pathBusy,
        Func<GameLocation, Point, Point, Queue<Point>?> findPath,
        Action<Queue<Point>> startPath, Action clearMovement,
        Func<bool, bool> setFishbot)
    {
        _fishingPhaseTicks++;
        if (_fishingPhase == 5)
        {
            _postCatchTicks++;
            if (local.CurrentTool is FishingRod caughtRod)
            {
                if (_postCatchTicks >= 90 && caughtRod.fishCaught)
                    caughtRod.doneHoldingFish(local, false);

                bool settled = !caughtRod.fishCaught
                    && !caughtRod.showingTreasure
                    && !caughtRod.isNibbling
                    && !caughtRod.isFishing
                    && !caughtRod.isCasting
                    && !caughtRod.castedButBobberStillInAir
                    && !caughtRod.pullingOutOfWater
                    && !local.UsingTool;
                _postCatchStableTicks = settled ? _postCatchStableTicks + 1 : 0;
                if (_postCatchStableTicks >= 15)
                {
                    ResetFishingCast(clearMovement);
                }
                else if (_postCatchTicks >= 240)
                {
                    caughtRod.doneHoldingFish(local, false);
                    caughtRod.doneFishing(local, false);
                    local.UsingTool = false;
                    local.canMove = true;
                }
            }
            else if (_postCatchTicks >= 30)
            {
                ResetFishingCast(clearMovement);
            }
            return;
        }

        if (_fishingPhase >= 2)
        {
            if (_activeFishingMode == CompanionFishingMode.Native
                && _fishingPhase == 2
                && local.CurrentTool is FishingRod nativeRod)
            {
                bool idleAfterCast = !nativeRod.isFishing
                    && !nativeRod.isNibbling
                    && !nativeRod.isCasting
                    && !nativeRod.castedButBobberStillInAir
                    && !nativeRod.pullingOutOfWater
                    && !nativeRod.fishCaught
                    && Game1.activeClickableMenu is not BobberBar;
                _nativeFishingIdleTicks = idleAfterCast
                    ? _nativeFishingIdleTicks + 1
                    : 0;
                if (_nativeFishingIdleTicks >= 30)
                {
                    if (_standTile.HasValue && _targetTile.HasValue)
                        _failedFishingAttempts.Add((_standTile.Value,
                            CastDistance(_standTile.Value, _targetTile.Value)));
                    _targetTile = null;
                    _standTile = null;
                    ResetFishingCast(clearMovement);
                    return;
                }
            }

            if (_activeFishingMode == CompanionFishingMode.Experimental
                && local.CurrentTool is FishingRod airborneRod)
            {
                LockBobberToSelectedWater(airborneRod);
                bool settledWithoutFishing = _fishingPhase == 2
                    && !airborneRod.isFishing
                    && !airborneRod.isNibbling
                    && !airborneRod.isCasting
                    && !airborneRod.castedButBobberStillInAir
                    && !airborneRod.pullingOutOfWater
                    && Game1.activeClickableMenu is not BobberBar;
                _fishingSettleTicks = settledWithoutFishing
                    ? _fishingSettleTicks + 1
                    : 0;
                if (_fishingSettleTicks >= 30 && _fishingStateAttempts < 3)
                {
                    _forcedFishingStart = true;
                    _fishingStateAttempts++;
                    _fishingSettleTicks = 0;
                    EstablishFishingStateAtSelectedWater(airborneRod, local);
                }
            }

            long fishCaughtNow = Convert.ToInt64(local.stats.FishCaught);
            if (local.CurrentTool is FishingRod displayedCatch && displayedCatch.fishCaught)
            {
                long statDelta = Math.Max(0, fishCaughtNow - _fishCaughtBefore);
                CompletedTargets += (int)Math.Min(int.MaxValue, Math.Max(1, statDelta));
                _fishCaughtBefore = fishCaughtNow;
                _fishingPhase = 5;
                _fishingPhaseTicks = 0;
                _postCatchTicks = 0;
                _postCatchStableTicks = 0;
                return;
            }
            if (fishCaughtNow > _fishCaughtBefore)
            {
                CompletedTargets += (int)Math.Min(int.MaxValue, fishCaughtNow - _fishCaughtBefore);
                _fishCaughtBefore = fishCaughtNow;
                _fishingPhase = 5;
                _fishingPhaseTicks = 0;
                _postCatchTicks = 0;
                _postCatchStableTicks = 0;
            }
            else if (DateTime.UtcNow - _fishingStartedAtUtc > TimeSpan.FromSeconds(90))
            {
                StopNativeFishing();
                ResetFishingCast(clearMovement);
            }
            else if (Game1.activeClickableMenu is BobberBar bar)
            {
                bar.bobberInBar = true;
                _bobberBarTicks++;
                if (_bobberBarTicks >= 180)
                    bar.distanceFromCatching = Math.Max(bar.distanceFromCatching, 1.01f);
                _fishingPhase = 4;
            }
            else if (local.CurrentTool is FishingRod activeRod && activeRod.isNibbling)
            {
                _nibbleTicks++;
                if (_nibbleTicks >= 12)
                {
                    local.EndUsingTool();
                    _fishingPhase = 3;
                    _fishingPhaseTicks = 0;
                }
            }
            return;
        }

        if (!_targetTile.HasValue)
        {
            var spot = FindFishingSpot(local, host, findPath);
            if (spot == null)
            {
                _noTargetTicks++;
                if (_noTargetTicks >= 30)
                    FinishTask(clearMovement, setFishbot, true);
                return;
            }
            _targetTile = spot.Value.Target;
            _standTile = spot.Value.Stand;
            if (spot.Value.Path.Count > 0)
            {
                startPath(spot.Value.Path);
                return;
            }
        }

        if (!_targetTile.HasValue || !_standTile.HasValue || pathBusy)
            return;
        if (local.TilePoint != _standTile.Value)
        {
            var path = findPath(local.currentLocation, local.TilePoint, _standTile.Value);
            if (path != null && path.Count > 0)
                startPath(path);
            else
            {
                _targetTile = null;
                _standTile = null;
            }
            return;
        }
        if (!SelectTool(local, typeof(FishingRod)))
        {
            FinishTask(clearMovement, setFishbot, true);
            return;
        }
        local.Position = _standTile.Value.ToVector2() * Game1.tileSize;
        FaceToward(local, _targetTile.Value);
        if (local.CurrentTool is not FishingRod rod)
        {
            FinishTask(clearMovement, setFishbot, true);
            return;
        }
        if (_fishingPhase == 0)
        {
            _fishCaughtBefore = Convert.ToInt64(local.stats.FishCaught);
            _fishingStartedAtUtc = DateTime.UtcNow;
            local.BeginUsingTool();
            _fishingPhase = 1;
            _fishingPhaseTicks = 0;
            return;
        }
        if (_fishingPhase == 1 && _fishingPhaseTicks >= 12)
        {
            // Keep a visible native cast. Automatic fishing prefers a safe
            // four-tile landing and falls back to three when the current level
            // or shore geometry cannot support it. Experimental fishing keeps
            // its networked bobber correction path.
            rod.castingPower = _activeFishingMode == CompanionFishingMode.Native
                ? CastingPowerForDistance(local,
                    CastDistance(_standTile!.Value, _targetTile!.Value))
                : 0.5f;
            local.EndUsingTool();
            if (_activeFishingMode == CompanionFishingMode.Experimental)
                LockBobberToSelectedWater(rod);
            _fishingPhase = 2;
            _fishingPhaseTicks = 0;
        }
    }

    private void ResetFishingCast(Action clearMovement)
    {
        clearMovement();
        _fishingPhase = 0;
        _fishingPhaseTicks = 0;
        _nibbleTicks = 0;
        _bobberBarTicks = 0;
        _postCatchTicks = 0;
        _postCatchStableTicks = 0;
        _forcedFishingStart = false;
        _nativeFishingIdleTicks = 0;
        _fishingSettleTicks = 0;
        _fishingStateAttempts = 0;
        _noTargetTicks = 0;
        _fishCaughtBefore = Convert.ToInt64(Game1.player?.stats.FishCaught ?? 0);
        _fishingStartedAtUtc = DateTime.UtcNow;
    }

    private (Point Target, Point Stand, Queue<Point> Path)? FindResourceTarget(
        Farmer local, Farmer host, bool chopping,
        Func<GameLocation, Point, Point, Queue<Point>?> findPath)
    {
        var location = local.currentLocation;
        var excluded = _lastHostTargets.GetValueOrDefault(chopping
            ? CompanionWorkKind.Chopping
            : CompanionWorkKind.Mining);
        IEnumerable<Point> candidates;
        if (chopping)
        {
            candidates = location.terrainFeatures.Pairs
                .Where(pair => pair.Value is Tree tree
                    && tree.growthStage.Value >= Tree.treeStage
                    && tree.treeType.Value is Tree.bushyTree or Tree.leafyTree
                        or Tree.pineTree or Tree.mahoganyTree
                    && !location.objects.ContainsKey(pair.Key))
                .Select(pair => new Point((int)pair.Key.X, (int)pair.Key.Y));
        }
        else
        {
            candidates = location.objects.Pairs
                .Where(pair => string.Equals(pair.Value.Name, "Stone", StringComparison.OrdinalIgnoreCase))
                .Select(pair => new Point((int)pair.Key.X, (int)pair.Key.Y));
        }

        foreach (var target in candidates
            .Where(tile => tile != excluded
                && Vector2.Distance(tile.ToVector2(), host.Tile) <= _workRadius)
            .OrderBy(tile => Vector2.Distance(tile.ToVector2(), local.Tile)))
        {
            var approach = FindApproach(location, local.TilePoint, target, findPath);
            if (approach != null)
                return (target, approach.Value.Stand, approach.Value.Path);
        }
        return null;
    }

    private bool IsResourceTarget(GameLocation location, Point target, bool chopping, Farmer host)
    {
        if (Vector2.Distance(target.ToVector2(), host.Tile) > _workRadius)
            return false;
        var tile = target.ToVector2();
        if (chopping)
        {
            return location.terrainFeatures.TryGetValue(tile, out var feature)
                && feature is Tree tree
                && tree.growthStage.Value >= Tree.treeStage
                && tree.treeType.Value is Tree.bushyTree or Tree.leafyTree
                    or Tree.pineTree or Tree.mahoganyTree
                && !location.objects.ContainsKey(tile);
        }
        return location.objects.TryGetValue(tile, out var obj)
            && string.Equals(obj.Name, "Stone", StringComparison.OrdinalIgnoreCase);
    }

    private (Point Target, Point Stand, Queue<Point> Path)? FindFishingSpot(Farmer local,
        Farmer host, Func<GameLocation, Point, Point, Queue<Point>?> findPath)
    {
        var location = local.currentLocation;
        int radius = (int)Math.Ceiling(_workRadius);
        (Point Target, Point Stand, Queue<Point> Path, double Score)? best = null;
        for (int distance = 1; distance <= radius; distance++)
        {
            for (int x = host.TilePoint.X - distance; x <= host.TilePoint.X + distance; x++)
            {
                for (int y = host.TilePoint.Y - distance; y <= host.TilePoint.Y + distance; y++)
                {
                    var stand = new Point(x, y);
                    if (Vector2.Distance(stand.ToVector2(), host.Tile) > _workRadius
                        || stand == host.TilePoint
                        || !IsPassable(location, stand))
                    {
                        continue;
                    }
                    foreach (var offset in AdjacentOffsets)
                    {
                        int maxDistance = MaxCastDistance(local, offset.X != 0);
                        foreach (int castDistance in new[] { 4, 3 })
                        {
                            if (castDistance > maxDistance
                                || _failedFishingAttempts.Contains((stand, castDistance)))
                            {
                                continue;
                            }
                            var water = new Point(
                                stand.X + offset.X * castDistance,
                                stand.Y + offset.Y * castDistance);
                            bool clearCast = Enumerable.Range(1, castDistance).All(step =>
                                location.isWaterTile(stand.X + offset.X * step,
                                    stand.Y + offset.Y * step));
                            var perpendicular = offset.X == 0
                                ? new Point(1, 0)
                                : new Point(0, 1);
                            bool wideLanding = location.isWaterTile(
                                    water.X + perpendicular.X, water.Y + perpendicular.Y)
                                && location.isWaterTile(
                                    water.X - perpendicular.X, water.Y - perpendicular.Y);
                            if (!clearCast || !wideLanding
                                || !location.isTileFishable(water.X, water.Y))
                            {
                                continue;
                            }
                            var path = stand == local.TilePoint
                                ? new Queue<Point>()
                                : findPath(location, local.TilePoint, stand);
                            if (path == null)
                                continue;
                            double hostDistance = Vector2.Distance(stand.ToVector2(), host.Tile);
                            double closePenalty = hostDistance < 2.5 ? 20 : 0;
                            double distancePenalty = castDistance == 4 ? 0 : 5;
                            double score = path.Count + closePenalty + distancePenalty;
                            if (best == null || score < best.Value.Score)
                                best = (water, stand, path, score);
                        }
                    }
                }
            }
        }
        return best.HasValue
            ? (best.Value.Target, best.Value.Stand, best.Value.Path)
            : null;
    }

    private static (Point Stand, Queue<Point> Path)? FindApproach(GameLocation location,
        Point start, Point target, Func<GameLocation, Point, Point, Queue<Point>?> findPath)
    {
        (Point Stand, Queue<Point> Path)? best = null;
        foreach (var offset in AdjacentOffsets)
        {
            var stand = new Point(target.X + offset.X, target.Y + offset.Y);
            if (!IsPassable(location, stand))
                continue;
            var path = stand == start ? new Queue<Point>() : findPath(location, start, stand);
            if (path == null)
                continue;
            if (best == null || path.Count < best.Value.Path.Count)
                best = (stand, path);
        }
        return best;
    }

    private static bool IsPassable(GameLocation location, Point tile)
    {
        if (tile.X < 0 || tile.Y < 0)
            return false;
        int width = location.Map.DisplayWidth / Game1.tileSize;
        int height = location.Map.DisplayHeight / Game1.tileSize;
        if (tile.X >= width || tile.Y >= height)
            return false;
        return location.isTilePassable(tile.ToVector2());
    }

    private static bool SelectTool(Farmer farmer, Type toolType)
    {
        if (toolType == typeof(FishingRod))
        {
            var bestRod = farmer.Items
                .Select((item, index) => new { Rod = item as FishingRod, Index = index })
                .Where(entry => entry.Rod != null)
                .OrderByDescending(entry => entry.Rod!.UpgradeLevel)
                .FirstOrDefault();
            if (bestRod != null)
            {
                farmer.CurrentToolIndex = bestRod.Index;
                return true;
            }
            return false;
        }
        for (int index = 0; index < farmer.Items.Count; index++)
        {
            var item = farmer.Items[index];
            if (item != null && toolType.IsInstanceOfType(item))
            {
                farmer.CurrentToolIndex = index;
                return true;
            }
        }
        return false;
    }

    private static bool SelectCombatWeapon(Farmer farmer)
    {
        var weapons = farmer.Items
            .Select((item, index) => new { Weapon = item as MeleeWeapon, Index = index })
            .Where(entry => entry.Weapon != null && !IsScythe(entry.Weapon))
            .OrderByDescending(entry => IsBoneSword(entry.Weapon!))
            .ThenByDescending(entry => entry.Weapon!.maxDamage.Value)
            .ToList();
        if (weapons.Count == 0)
            return false;
        farmer.CurrentToolIndex = weapons[0].Index;
        return true;
    }

    private static bool IsScythe(MeleeWeapon weapon)
    {
        string id = weapon.ItemId;
        return string.Equals(id, MeleeWeapon.scytheId, StringComparison.Ordinal)
            || string.Equals(id, MeleeWeapon.goldenScytheId, StringComparison.Ordinal)
            || string.Equals(id, MeleeWeapon.iridiumScytheID, StringComparison.Ordinal);
    }

    private static bool IsBoneSword(MeleeWeapon weapon)
    {
        return weapon.Name.Contains("Bone Sword", StringComparison.OrdinalIgnoreCase)
            || weapon.DisplayName.Contains("骨剑", StringComparison.OrdinalIgnoreCase);
    }

    private void LockBobberToSelectedWater(FishingRod rod)
    {
        if (!_targetTile.HasValue
            || rod.isFishing
            || rod.isNibbling
            || Game1.activeClickableMenu is BobberBar
            || (!rod.isCasting && !rod.castedButBobberStillInAir))
        {
            return;
        }

        Point tile = _targetTile.Value;
        var waterCenter = new Vector2(
            (tile.X + 0.5f) * Game1.tileSize,
            (tile.Y + 0.5f) * Game1.tileSize);
        rod.bobber.Set(waterCenter);
    }

    internal void LockFishingBobberBeforeDoFunction(FishingRod rod,
        GameLocation location, Farmer who)
    {
        if (ActiveKind != CompanionWorkKind.Fishing
            || _activeFishingMode != CompanionFishingMode.Experimental
            || !_targetTile.HasValue
            || Game1.player == null
            || who == null
            || who.UniqueMultiplayerID != Game1.player.UniqueMultiplayerID)
        {
            return;
        }

        Point tile = _targetTile.Value;
        if (!location.isTileFishable(tile.X, tile.Y))
            return;
        var waterCenter = new Vector2(
            (tile.X + 0.5f) * Game1.tileSize,
            (tile.Y + 0.5f) * Game1.tileSize);
        rod.bobber.Set(waterCenter);
        _fishingDoFunctionCalls++;
    }

    internal void ObserveFishingDoFunctionAfter(FishingRod rod, Farmer who)
    {
        if (ActiveKind != CompanionWorkKind.Fishing
            || Game1.player == null
            || who == null
            || who.UniqueMultiplayerID != Game1.player.UniqueMultiplayerID)
        {
            return;
        }
        _lastDoFunctionFishingAfter = rod.isFishing;
    }

    private void EstablishFishingStateAtSelectedWater(FishingRod rod, Farmer local)
    {
        if (!_targetTile.HasValue || local.currentLocation == null)
            return;
        Point tile = _targetTile.Value;
        if (!local.currentLocation.canFishHere()
            || !local.currentLocation.isTileFishable(tile.X, tile.Y))
        {
            return;
        }
        var waterCenter = new Vector2(
            (tile.X + 0.5f) * Game1.tileSize,
            (tile.Y + 0.5f) * Game1.tileSize);
        rod.bobber.Set(waterCenter);
        rod.clearWaterDistance = FishingRod.distanceToLand(
            tile.X, tile.Y, local.currentLocation, false);
        rod.isTimingCast = false;
        rod.isCasting = false;
        rod.castedButBobberStillInAir = false;
        rod.pullingOutOfWater = false;
        rod.isNibbling = false;
        rod.hit = false;
        rod.fishCaught = false;
        rod.hadBobber = true;
        rod.fishingBiteAccumulator = 0f;
        rod.fishingNibbleAccumulator = 0f;
        var bobberTile = new Vector2(tile.X + 0.5f, tile.Y + 0.5f);
        rod.timeUntilFishingBite = CalculateBiteTimeMethod?.Invoke(rod,
            new object[] { bobberTile, false, local }) is float biteTime
            ? biteTime
            : 2000f;
        rod.isFishing = true;
        local.UsingTool = true;
        local.canMove = false;
        _lastDoFunctionFishingAfter = rod.isFishing;
    }

    private static int CastDistance(Point stand, Point target) =>
        Math.Abs(target.X - stand.X) + Math.Abs(target.Y - stand.Y);

    private static int MaxCastDistance(Farmer farmer, bool horizontal)
    {
        int addedDistance = farmer.FishingLevel >= 15 ? 4
            : farmer.FishingLevel >= 8 ? 3
            : farmer.FishingLevel >= 4 ? 2
            : farmer.FishingLevel >= 1 ? 1
            : 0;
        return addedDistance + (horizontal ? 4 : 3);
    }

    private static float CastingPowerForDistance(Farmer farmer, int castDistance)
    {
        bool horizontal = farmer.FacingDirection is 1 or 3;
        int maxDistance = MaxCastDistance(farmer, horizontal);
        return Math.Clamp((float)castDistance / maxDistance, 0.05f, 1f);
    }

    private static void StopNativeFishing()
    {
        if (Game1.activeClickableMenu is BobberBar)
            Game1.exitActiveMenu();
        if (Game1.player?.CurrentTool is not FishingRod rod)
            return;
        if (rod.fishCaught || rod.showingTreasure)
            rod.doneHoldingFish(Game1.player, false);
        if (rod.isFishing || rod.isCasting || rod.isNibbling
            || rod.castedButBobberStillInAir || rod.pullingOutOfWater)
        {
            rod.doneFishing(Game1.player, false);
        }
        rod.isTimingCast = false;
        rod.isCasting = false;
        rod.castedButBobberStillInAir = false;
        rod.isFishing = false;
        rod.isNibbling = false;
        rod.pullingOutOfWater = false;
        rod.hit = false;
        rod.hadBobber = false;
        rod.fishCaught = false;
        rod.showingTreasure = false;
        rod.timeUntilFishingBite = 0f;
        rod.fishingBiteAccumulator = 0f;
        rod.fishingNibbleAccumulator = 0f;
        rod.bobber.Set(Vector2.Zero);
        Game1.player.UsingTool = false;
        Game1.player.canMove = true;
        Game1.player.FarmerSprite.PauseForSingleAnimation = false;
    }

    private static void FaceToward(Farmer farmer, Point target)
    {
        int dx = target.X - farmer.TilePoint.X;
        int dy = target.Y - farmer.TilePoint.Y;
        farmer.FacingDirection = Math.Abs(dx) > Math.Abs(dy)
            ? (dx > 0 ? 1 : 3)
            : (dy > 0 ? 2 : 0);
    }

    private static bool EnsureFacingTarget(Farmer farmer, Point stand, Point target)
    {
        if (farmer.TilePoint != stand)
            return false;
        FaceToward(farmer, target);
        if (GetFacingTile(farmer) == target)
            return true;

        // Correct sub-tile drift left by path movement before using a tool.
        farmer.Position = stand.ToVector2() * Game1.tileSize;
        FaceToward(farmer, target);
        return GetFacingTile(farmer) == target;
    }

    private static Point GetFacingTile(Farmer farmer)
    {
        var tile = farmer.TilePoint;
        return farmer.FacingDirection switch
        {
            0 => new Point(tile.X, tile.Y - 1),
            1 => new Point(tile.X + 1, tile.Y),
            2 => new Point(tile.X, tile.Y + 1),
            3 => new Point(tile.X - 1, tile.Y),
            _ => tile
        };
    }

    private void TryShowReturnHeart(Farmer local, Farmer host, Action<int> showEmote)
    {
        if (!_pendingReturnHeart || local.currentLocation == null || host.currentLocation == null)
            return;
        if (!string.Equals(local.currentLocation.NameOrUniqueName,
                host.currentLocation.NameOrUniqueName, StringComparison.Ordinal)
            || Vector2.Distance(local.Tile, host.Tile) > 5f)
        {
            return;
        }
        showEmote(20);
        _pendingReturnHeart = false;
    }

    private static CompanionWorkKind ParseKind(string kind)
    {
        return (kind ?? "").Trim().ToLowerInvariant() switch
        {
            "chop" or "chopping" or "tree" => CompanionWorkKind.Chopping,
            "mine" or "mining" or "rock" => CompanionWorkKind.Mining,
            "fish" or "fishing" => CompanionWorkKind.Fishing,
            _ => CompanionWorkKind.None
        };
    }
}
