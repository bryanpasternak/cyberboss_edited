const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const entry = fs.readFileSync(path.join(__dirname, "..", "NagiBridge-main", "ModEntry.cs"), "utf8");
const follower = fs.readFileSync(path.join(__dirname, "..", "NagiBridge-main", "CompanionFollower.cs"), "utf8");
const workmate = fs.readFileSync(path.join(__dirname, "..", "NagiBridge-main", "CompanionWorkmate.cs"), "utf8");
const config = fs.readFileSync(path.join(__dirname, "..", "NagiBridge-main", "ModConfig.cs"), "utf8");
const router = fs.readFileSync(path.join(__dirname, "..", "NagiBridge-main", "CompanionApiRouter.cs"), "utf8");

test("companion follow uses a five-tile quiet zone and dynamic catch-up speed", () => {
  assert.match(config, /CompanionFollowStartDistance[^=]*= 6f/);
  assert.match(config, /CompanionFollowStopDistance[^=]*= 5f/);
  assert.match(config, /CompanionSpeedMultiplier[^=]*= 1\.6f/);
  assert.match(config, /CompanionCatchUpSpeedMultiplier[^=]*= 2f/);
  assert.match(follower, /DistanceTiles > 9/);
  assert.match(follower, /OwnsMovement && DistanceTiles <= _stopDistance/);
  assert.match(follower, /!OwnsMovement && DistanceTiles <= _startDistance/);
  assert.match(entry, /e\.IsMultipleOf\(10\) && _companionFollower/);
});

test("host work gestures keep independent three-second counters across tool switches", () => {
  assert.match(entry, /CompanionWorkGesture/);
  assert.match(entry, /BroadcastCompanionWorkGesture\("chop"/);
  assert.match(entry, /BroadcastCompanionWorkGesture\("mine"/);
  assert.match(entry, /BroadcastCompanionWorkGesture\("fish"/);
  assert.match(workmate, /Dictionary<CompanionWorkKind, DateTime> _lastGestureAt/);
  assert.match(workmate, /Dictionary<CompanionWorkKind, int> _gestureCounts/);
  assert.match(workmate, /count >= 2/);
  assert.doesNotMatch(workmate, /tool.*reset|reset.*tool/i);
  assert.match(entry, /IsBeginningFishingCast\(fishingRod\)/);
  assert.match(entry, /!rod\.isFishing[\s\S]*!rod\.isNibbling[\s\S]*!rod\.fishCaught/);
  assert.match(workmate, /_requestedFishingMode = CompanionFishingMode\.Native/);
  assert.match(workmate, /_requestedFishingMode = CompanionFishingMode\.Experimental/);
});

test("work mode expands locally, cancels beyond ten tiles, and returns with a heart", () => {
  assert.match(config, /CompanionWorkmateEnabled[^=]*= false/);
  assert.match(config, /CompanionWorkRadius[^=]*= 8f/);
  assert.match(config, /CompanionWorkCancelDistance[^=]*= 10f/);
  assert.match(workmate, /hostDistance > _cancelDistance/);
  assert.match(workmate, /Vector2\.Distance\(tile\.ToVector2\(\), host\.Tile\) <= _workRadius/);
  assert.match(workmate, /tree\.treeType\.Value is Tree\.bushyTree or Tree\.leafyTree/);
  assert.match(workmate, /!location\.objects\.ContainsKey\(pair\.Key\)/);
  assert.match(workmate, /showEmote\(20\)/);
  assert.match(entry, /CompanionEmote/);
  assert.match(entry, /farmer\?\.doEmote\(emote\.emoteId\)/);
});

test("workmate guards Susu, keeps the farmhand healthy, and exposes an explicit work endpoint", () => {
  assert.match(workmate, /OfType<Monster>\(\)/);
  assert.match(workmate, /Vector2\.Distance\(monster\.Tile, host\.Tile\) <= 4\.5f/);
  assert.match(workmate, /Vector2\.Distance\(monster\.Tile, local\.Tile\) <= 4\.5f/);
  assert.match(workmate, /local\.health = local\.maxHealth/);
  assert.match(workmate, /local\.Stamina = local\.MaxStamina/);
  assert.match(router, /\["\/companion\/work"\] = work/);
  assert.match(entry, /work = _companionWorkmate\?\.Snapshot\(\)/);
});

test("fishing keeps a native automatic route and an isolated experimental route", () => {
  assert.match(workmate, /location\.isWaterTile/);
  assert.match(workmate, /location\.isTileFishable\(water\.X, water\.Y\)/);
  assert.match(workmate, /local\.stats\.FishCaught/);
  assert.match(workmate, /findPath\(local\.currentLocation, local\.TilePoint, _standTile\.Value\)/);
  assert.match(workmate, /local\.BeginUsingTool\(\)/);
  assert.match(workmate, /_activeFishingMode == CompanionFishingMode\.Native/);
  assert.match(workmate, /CastingPowerForDistance\(local/);
  assert.match(workmate, /OrderByDescending\(entry => entry\.Rod!\.UpgradeLevel\)/);
  assert.match(workmate, /foreach \(int castDistance in new\[\] \{ 4, 3 \}\)/);
  assert.match(workmate, /MaxCastDistance\(local, offset\.X != 0\)/);
  assert.match(workmate, /_activeFishingMode == CompanionFishingMode\.Experimental/);
  assert.match(workmate, /local\.EndUsingTool\(\)/);
  assert.match(workmate, /LockBobberToSelectedWater\(rod\)/);
  assert.match(workmate, /rod\.bobber\.Set\(waterCenter\)/);
  assert.match(workmate, /LockFishingBobberBeforeDoFunction/);
  assert.match(workmate, /ObserveFishingDoFunctionAfter/);
  assert.match(entry, /CompanionFishingDoFunctionPrefix/);
  assert.match(entry, /CompanionFishingDoFunctionPostfix/);
  assert.match(entry, /typeof\(FishingRod\), nameof\(FishingRod\.DoFunction\)/);
  assert.match(workmate, /tile\.X \+ 0\.5f/);
  assert.match(workmate, /tile\.Y \+ 0\.5f/);
  assert.match(workmate, /Game1\.activeClickableMenu is BobberBar/);
  assert.match(workmate, /_bobberBarTicks >= 180/);
  assert.match(workmate, /bar\.distanceFromCatching = Math\.Max\(bar\.distanceFromCatching, 1\.01f\)/);
  assert.match(workmate, /caughtRod\.doneHoldingFish\(local, false\)/);
  assert.match(workmate, /displayedCatch && displayedCatch\.fishCaught/);
  assert.match(workmate, /Math\.Max\(1, statDelta\)/);
  assert.match(workmate, /_postCatchStableTicks >= 15/);
  assert.match(workmate, /!caughtRod\.fishCaught[\s\S]*!caughtRod\.isNibbling[\s\S]*!local\.UsingTool/);
  assert.match(workmate, /ResetFishingCast\(clearMovement\)/);
  assert.match(workmate, /EstablishFishingStateAtSelectedWater/);
  assert.match(workmate, /_fishingSettleTicks >= 30/);
  assert.match(workmate, /_fishingStateAttempts < 3/);
  assert.match(workmate, /FishingRod\.distanceToLand/);
  assert.match(workmate, /rod\.timeUntilFishingBite = CalculateBiteTimeMethod/);
  assert.match(workmate, /rod\.isFishing = true/);
  assert.match(workmate, /local\.UsingTool = true/);
  assert.match(workmate, /local\.canMove = false/);
  assert.match(workmate, /_failedFishingAttempts\.Add/);
  assert.match(workmate, /_failedFishingAttempts\.Contains\(\(stand, castDistance\)\)/);
  assert.match(workmate, /bool idleAfterCast = !nativeRod\.isFishing[\s\S]*!nativeRod\.castedButBobberStillInAir/);
  assert.match(workmate, /_nativeFishingIdleTicks >= 30/);
  assert.match(workmate, /_failedFishingAttempts\.Add\(\(_standTile\.Value,[\s\S]*CastDistance\(_standTile\.Value, _targetTile\.Value\)\)\)/);
  assert.match(workmate, /_targetTile = null;[\s\S]*_standTile = null;[\s\S]*ResetFishingCast\(clearMovement\)/);
  assert.match(workmate, /local\.Position = _standTile\.Value\.ToVector2\(\) \* Game1\.tileSize/);
  assert.match(workmate, /Enumerable\.Range\(1, castDistance\)\.All/);
  assert.match(workmate, /bool wideLanding/);
  assert.match(workmate, /rod\.doneHoldingFish\(Game1\.player, false\)/);
  assert.match(workmate, /rod\.isFishing = false/);
  assert.match(workmate, /rod\.bobber\.Set\(Vector2\.Zero\)/);
  assert.match(workmate, /Game1\.player\.FarmerSprite\.PauseForSingleAnimation = false/);
  assert.match(workmate, /doFunctionEnteredFishing = _lastDoFunctionFishingAfter/);
  assert.match(workmate, /ActiveKind != CompanionWorkKind\.Fishing/);
  assert.match(workmate, /StopNativeFishing/);
});

test("tool work validates exact facing tiles and combat skips scythes", () => {
  assert.match(entry, /next\.X \* Game1\.tileSize, next\.Y \* Game1\.tileSize/);
  assert.match(workmate, /EnsureFacingTarget/);
  assert.match(workmate, /GetFacingTile\(farmer\) == target/);
  assert.match(workmate, /SelectCombatWeapon/);
  assert.match(workmate, /MeleeWeapon\.scytheId/);
  assert.match(workmate, /MeleeWeapon\.goldenScytheId/);
  assert.match(workmate, /MeleeWeapon\.iridiumScytheID/);
  assert.match(workmate, /IsBoneSword/);
});
