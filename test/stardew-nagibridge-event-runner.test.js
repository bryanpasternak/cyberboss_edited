const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const source = fs.readFileSync(
  path.join(__dirname, "..", "NagiBridge-main", "ModEntry.cs"),
  "utf8",
);
const config = fs.readFileSync(
  path.join(__dirname, "..", "NagiBridge-main", "ModConfig.cs"),
  "utf8",
);

test("farmhand event runner batches dialogue and pauses only for real choices", () => {
  assert.match(config, /CompanionEventRunnerEnabled \{ get; set; \} = true/);
  assert.match(source, /RunCompanionEventMenus\(\);/);
  assert.match(source, /companion_event_transcript/);
  assert.match(source, /transcript = _companionDialogueTranscript\.ToArray\(\)/);
  assert.match(source, /companion_choice_required/);
  assert.match(source, /TimeSpan\.FromMilliseconds\(750\)/);
  assert.match(source, /companion_choice_required[\s\S]{0,500}retry = false/);
  assert.match(source, /responses = responses\.Select/);
  assert.match(source, /if \(currentEvent != null\)/);
  assert.match(source, /dialogueBox\.receiveLeftClick\(0, 0\)/);
});

test("sleep confirmation and shipping menus are handled locally", () => {
  assert.match(config, /CompanionAutoCloseShippingMenu \{ get; set; \} = true/);
  assert.match(source, /menu is ShippingMenu/);
  assert.match(source, /companion_shipping_closed/);
  assert.doesNotMatch(source, /!ReferenceEquals\(menu, _lastCompanionShippingMenu\)/);
  assert.match(source, /if \(_lastCompanionShippingMenu != null && Game1\.player != null\)/);
  assert.match(source, /hostConfirmedSleep/);
  assert.match(source, /TryChooseDialogueResponse\(dialogueBox, yesIndex/);
});

test("multiplayer item offers are accepted locally without waking the agent", () => {
  assert.match(source, /IsCompanionItemOfferDialogue\(dialogueBox, dialogue, responses\)/);
  assert.match(source, /dialogueBox\.characterDialogue\?\.isItemGrabDialogue\(\) == true/);
  assert.match(source, /dialogue\.Contains\("向你提供"/);
  assert.match(source, /dialogue\.Contains\("offers you"/);
  assert.match(source, /dialogue\.StartsWith\(farmer\.Name/);
  assert.match(source, /\(hostConfirmedSleep \|\| itemGrabOffer\)/);
});

test("ordinary level-up pages close locally while profession choices stay open", () => {
  assert.match(source, /menu is LevelUpMenu levelUpMenu && !levelUpMenu\.isProfessionChooser/);
  assert.match(source, /levelUpMenu\.receiveKeyPress\(Keys\.Escape\)/);
  assert.match(source, /companion_levelup_closed/);
});

test("menu reads expose a fingerprint and clicks reject stale menus", () => {
  assert.match(source, /BuildMenuFingerprint\(IClickableMenu menu\)/);
  assert.match(source, /fingerprint = BuildMenuFingerprint\(menu\)/);
  assert.match(source, /expectedFingerprint/);
  assert.match(source, /Menu changed before click/);
  assert.match(source, /verificationPending = !advanced/);
});

test("full ItemGrabMenu emits one inventory decision and exposes a safe resolver", () => {
  assert.match(source, /menu is ItemGrabMenu itemGrabMenu/);
  assert.match(source, /companion_inventory_required/);
  assert.match(source, /CreateCompanionInventorySnapshot/);
  assert.match(source, /"\/menu\/item-grab\/resolve" => HandleItemGrabResolve\(ctx\)/);
  assert.match(source, /Menu changed before inventory decision/);
  assert.match(source, /discardedItem\.canBeShipped\(\)/);
  assert.match(source, /discardedItem\.canBeTrashed\(\)/);
  assert.match(source, /menu\.behaviorOnItemGrab\?\.Invoke\(pendingItem, farmer\)/);
});

