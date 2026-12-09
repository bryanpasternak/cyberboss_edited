const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const source = fs.readFileSync(
  path.resolve(__dirname, "..", "NagiBridge-main", "ModEntry.cs"),
  "utf8",
);

test("NagiBridge turns host actions into quiet semantic activity events", () => {
  assert.match(source, /CaptureHostActivity\(e\.Button\)/);
  assert.match(source, /_companionEvents\.Add\("player_activity"/);
  assert.match(source, /case Axe:[\s\S]*axeFeature is Tree/);
  assert.doesNotMatch(source, /axeFeature is FruitTree/);
  assert.match(source, /case Pickaxe:[\s\S]*"敲石头挖矿"/);
  assert.match(source, /case FishingRod:[\s\S]*"钓鱼"/);
  assert.match(source, /targetObject\.bigCraftable\.Value[\s\S]*"加工农产品"/);
});

test("five valid watering actions become one watering activity", () => {
  assert.match(source, /wateringCan\.WaterLeft > 0/);
  assert.match(source, /wateringFeature is HoeDirt dirt/);
  assert.match(source, /dirt\.state\.Value != 1/);
  assert.match(source, /_companionValidWateringActions >= 5/);
  assert.match(source, /_companionValidWateringActions -= 5/);
  assert.match(source, /AddHostActivity\("farming", "浇地", 5\)/);
});

test("item-grab offers from Susu are accepted locally instead of waiting for a wake", () => {
  assert.match(source, /characterDialogue\?\.isItemGrabDialogue\(\) == true/);
  assert.match(source, /\(hostConfirmedSleep \|\| itemGrabOffer\)/);
  assert.match(source, /TryChooseDialogueResponse\(dialogueBox, yesIndex/);
});
