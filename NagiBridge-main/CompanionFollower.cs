using System;
using System.Collections.Generic;
using Microsoft.Xna.Framework;
using StardewModdingAPI;
using StardewValley;

namespace NagiBridge;

/// <summary>
/// Keeps the local farmhand near the host player. Decisions run about six times per second;
/// the existing ModEntry movement loop performs smooth per-tick walking.
/// </summary>
internal sealed class CompanionFollower
{
    private static readonly Point[] LandingOffsets =
    {
        new(0, 2), new(-1, 2), new(1, 2),
        new(-2, 0), new(2, 0),
        new(0, -2), new(-1, -2), new(1, -2),
        new(0, 1), new(-1, 1), new(1, 1),
        new(-1, 0), new(1, 0), new(0, -1)
    };

    private readonly IMonitor _monitor;
    private readonly float _startDistance;
    private readonly float _stopDistance;
    private readonly float _normalSpeedMultiplier;
    private readonly float _catchUpSpeedMultiplier;
    private DateTime _manualPauseUntilUtc = DateTime.MinValue;
    private DateTime _differentLocationSinceUtc = DateTime.MinValue;
    private DateTime _nextCrossMapAttemptUtc = DateTime.MinValue;
    private DateTime _nextSameMapRecoveryUtc = DateTime.MinValue;
    private string _pendingLocationName = "";
    private int _failedPathSeconds;

    public CompanionFollower(IMonitor monitor, bool enabled, float startDistance = 6f,
        float stopDistance = 5f, float normalSpeedMultiplier = 1.6f,
        float catchUpSpeedMultiplier = 2f)
    {
        _monitor = monitor;
        Enabled = enabled;
        _startDistance = Math.Max(2f, startDistance);
        _stopDistance = Math.Clamp(stopDistance, 1f, _startDistance);
        _normalSpeedMultiplier = Math.Clamp(normalSpeedMultiplier, 1f, 2.5f);
        _catchUpSpeedMultiplier = Math.Max(_normalSpeedMultiplier,
            Math.Clamp(catchUpSpeedMultiplier, 1f, 3f));
    }

    public bool Enabled { get; set; }
    public bool OwnsMovement { get; private set; }
    public string Status { get; private set; } = "idle";
    public string TargetName { get; private set; } = "";
    public long TargetId { get; private set; }
    public double DistanceTiles { get; private set; }
    public float MovementSpeedMultiplier { get; private set; } = 1f;

    public void SuspendForManualControl(TimeSpan? duration = null)
    {
        OwnsMovement = false;
        _manualPauseUntilUtc = DateTime.UtcNow + (duration ?? TimeSpan.FromSeconds(10));
        Status = "manual_pause";
    }

    public void ResumeAutomatic()
    {
        _manualPauseUntilUtc = DateTime.MinValue;
        Status = "idle";
    }

    public void NotifyMovementCleared()
    {
        OwnsMovement = false;
    }

    public void Update(
        bool movementBusy,
        Func<GameLocation, Point, Point, Queue<Point>?> findPath,
        Action<Queue<Point>> startPath,
        Action clearMovement,
        Action<GameLocation, Point> reposition)
    {
        if (!Enabled)
        {
            Status = "disabled";
            return;
        }
        if (!Context.IsWorldReady || Game1.player == null || Game1.MasterPlayer == null)
        {
            Status = "world_not_ready";
            return;
        }

        var local = Game1.player;
        var target = Game1.MasterPlayer;
        TargetName = target.Name;
        TargetId = target.UniqueMultiplayerID;

        if (local.UniqueMultiplayerID == target.UniqueMultiplayerID)
        {
            Status = "target_player";
            DistanceTiles = 0;
            return;
        }
        if (DateTime.UtcNow < _manualPauseUntilUtc)
        {
            Status = "manual_pause";
            return;
        }
        bool festivalFreeMovement = Game1.eventUp && Game1.isFestival()
            && local.canMove && target.canMove;
        if (Game1.activeClickableMenu != null
            || (Game1.eventUp && !festivalFreeMovement)
            || local.UsingTool)
        {
            Status = "local_busy";
            return;
        }

        var localLocation = local.currentLocation;
        var targetLocation = target.currentLocation;
        if (localLocation == null || targetLocation == null)
        {
            Status = "location_unknown";
            return;
        }

        string localLocationName = localLocation.NameOrUniqueName;
        string targetLocationName = targetLocation.NameOrUniqueName;
        if (!string.Equals(localLocationName, targetLocationName, StringComparison.Ordinal))
        {
            DistanceTiles = -1;
            if (!string.Equals(_pendingLocationName, targetLocationName, StringComparison.Ordinal))
            {
                _pendingLocationName = targetLocationName;
                _differentLocationSinceUtc = DateTime.UtcNow;
                _nextCrossMapAttemptUtc = DateTime.UtcNow.AddSeconds(1);
                Status = "waiting_cross_map";
                return;
            }
            if ((DateTime.UtcNow - _differentLocationSinceUtc).TotalSeconds < 1
                || DateTime.UtcNow < _nextCrossMapAttemptUtc)
            {
                Status = "waiting_cross_map";
                return;
            }

            var landing = FindLandingTile(targetLocation, target.TilePoint);
            if (landing == null)
            {
                _nextCrossMapAttemptUtc = DateTime.UtcNow.AddSeconds(1);
                Status = "landing_unavailable";
                return;
            }
            clearMovement();
            OwnsMovement = false;
            // warpFarmer completes through the game's transition pipeline. Do
            // not restart that transition every follow tick or the sprite will
            // repeatedly fade/flash without ever leaving the old map.
            _nextCrossMapAttemptUtc = DateTime.UtcNow.AddSeconds(3);
            Game1.warpFarmer(targetLocationName, landing.Value.X, landing.Value.Y, false);
            Status = "cross_map_catch_up";
            _failedPathSeconds = 0;
            _nextSameMapRecoveryUtc = DateTime.MinValue;
            return;
        }

        _pendingLocationName = "";
        _differentLocationSinceUtc = DateTime.MinValue;
        _nextCrossMapAttemptUtc = DateTime.MinValue;
        DistanceTiles = Vector2.Distance(local.Tile, target.Tile);
        MovementSpeedMultiplier = DistanceTiles > 9
            ? _catchUpSpeedMultiplier
            : _normalSpeedMultiplier;
        if ((OwnsMovement && DistanceTiles <= _stopDistance)
            || (!OwnsMovement && DistanceTiles <= _startDistance))
        {
            if (OwnsMovement)
                clearMovement();
            OwnsMovement = false;
            Status = "near_target";
            MovementSpeedMultiplier = 1f;
            _failedPathSeconds = 0;
            return;
        }
        if (movementBusy && !OwnsMovement)
        {
            Status = "manual_movement_active";
            return;
        }

        var destination = FindLandingTile(targetLocation, target.TilePoint);
        if (destination == null)
        {
            _failedPathSeconds++;
            Status = "landing_unavailable";
            return;
        }
        var path = findPath(localLocation, local.TilePoint, destination.Value);
        if (path == null || path.Count == 0)
        {
            _failedPathSeconds++;
            if (DistanceTiles >= 10
                && _failedPathSeconds >= 3
                && DateTime.UtcNow >= _nextSameMapRecoveryUtc)
            {
                clearMovement();
                OwnsMovement = false;
                reposition(localLocation, destination.Value);
                _nextSameMapRecoveryUtc = DateTime.UtcNow.AddSeconds(3);
                _failedPathSeconds = 0;
                Status = "same_map_catch_up";
                return;
            }
            Status = "path_unavailable";
            return;
        }

        _failedPathSeconds = 0;
        _nextSameMapRecoveryUtc = DateTime.MinValue;
        OwnsMovement = true;
        startPath(path);
        Status = "following";
    }

    public object Snapshot()
    {
        return new
        {
            enabled = Enabled,
            status = Status,
            targetName = TargetName,
            targetId = TargetId,
            distanceTiles = DistanceTiles,
            startDistance = _startDistance,
            stopDistance = _stopDistance,
            movementSpeedMultiplier = MovementSpeedMultiplier,
            manualPauseUntilUtc = _manualPauseUntilUtc == DateTime.MinValue
                ? null
                : _manualPauseUntilUtc.ToString("O")
        };
    }

    private Point? FindLandingTile(GameLocation location, Point targetTile)
    {
        foreach (var offset in LandingOffsets)
        {
            var candidate = new Point(targetTile.X + offset.X, targetTile.Y + offset.Y);
            if (IsPassable(location, candidate))
                return candidate;
        }

        _monitor.Log($"No clear companion landing tile found near {location.NameOrUniqueName} ({targetTile.X},{targetTile.Y}); waiting for a safe tile.", LogLevel.Debug);
        return null;
    }

    private static bool IsPassable(GameLocation location, Point tile)
    {
        if (tile.X < 0 || tile.Y < 0)
            return false;
        int width = location.Map.DisplayWidth / Game1.tileSize;
        int height = location.Map.DisplayHeight / Game1.tileSize;
        if (tile.X >= width || tile.Y >= height)
            return false;
        return location.isTilePassable(new Vector2(tile.X, tile.Y));
    }
}
