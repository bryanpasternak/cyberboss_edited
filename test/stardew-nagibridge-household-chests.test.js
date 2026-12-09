const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const source = fs.readFileSync(
  path.join(__dirname, "..", "NagiBridge-main", "ModEntry.cs"),
  "utf8",
);
const router = fs.readFileSync(
  path.join(__dirname, "..", "NagiBridge-main", "CompanionApiRouter.cs"),
  "utf8",
);
const catalog = fs.readFileSync(
  path.join(__dirname, "..", "NagiBridge-main", "HouseholdCatalog.cs"),
  "utf8",
);
const rules = fs.readFileSync(
  path.join(__dirname, "..", "NagiBridge-main", "HouseholdRules.cs"),
  "utf8",
);
const inventory = fs.readFileSync(
  path.join(__dirname, "..", "NagiBridge-main", "HouseholdInventoryService.cs"),
  "utf8",
);

test("NagiBridge exposes read-only household chest listing and item search", () => {
  assert.match(router, /\["\/companion\/chests"\] = chests/);
  assert.match(router, /\["\/companion\/items"\] = items/);
  assert.match(source, /_householdCatalog\.List\(\)/);
  assert.match(source, /_householdCatalog\.List\(query\)/);
  assert.match(catalog, /building\.GetIndoors\(\)/);
  assert.match(catalog, /chest\.GetActualCapacity\(\)/);
  assert.match(catalog, /HouseholdRules\.MatchesQuery\(item, query\)/);
  assert.match(rules, /item\.DisplayName\.Contains\(query/);
});

test("household chest names persist on the chest object itself", () => {
  assert.match(catalog, /ChestLabelKey = "NagiBridge\/HouseholdName"/);
  assert.match(router, /\["\/companion\/chests\/label"\] = chestLabel/);
  assert.match(source, /chest\.modData\[HouseholdCatalog\.ChestLabelKey\] = label/);
  assert.match(source, /chest\.modData\.Remove\(HouseholdCatalog\.ChestLabelKey\)/);
});

test("give fails visibly before opening a discard menu when the backpack is full", () => {
  assert.match(source, /farmer\.couldInventoryAcceptThisItem\(item\)/);
  assert.match(source, /error = "inventory_full"/);
  assert.match(source, /var leftover = farmer\.addItemToInventory\(item\)/);
  assert.match(source, /error = leftover == null \? null : "inventory_partial"/);
});

test("a placed sign can become an in-game household chest bulletin board", () => {
  assert.match(source, /HouseholdBoardKey = "NagiBridge\/HouseholdBoard"/);
  assert.match(router, /\["\/companion\/chests\/board"\] = chestBoard/);
  assert.match(source, /e\.Button\.IsActionButton\(\)/);
  assert.match(source, /TryOpenHouseholdBoard\(\)/);
  assert.match(source, /new DialogueBox\(string\.Join\("\\n", lines\)\)/);
  assert.match(source, /household_board_opened/);
});

test("household organization routes the local farmhand backpack into persistent category labels", () => {
  assert.match(router, /\["\/companion\/household\/organize"\] = householdOrganize/);
  assert.match(source, /_householdInventory!\.Organize\(Game1\.player\)/);
  assert.match(rules, /RawLabel = "基础原料·矿业"/);
  assert.match(rules, /SeedLabel = "种子·肥料"/);
  assert.match(rules, /CropLabel = "作物·花卉·采集"/);
  assert.match(rules, /EquipmentLabel = "装备·服饰"/);
  assert.match(rules, /CollectionLabel = "古物·矿物收藏"/);
  assert.match(rules, /FishLabel = "鱼类·水产鱼饵"/);
  assert.match(inventory, /HouseholdRules\.ShouldKeepInPlayerInventory\(item\)/);
  assert.match(rules, /item is Tool/);
  assert.match(rules, /item is SpecialItem/);
  assert.match(inventory, /destination\.Chest\.addItem\(remaining\)/);
  assert.match(inventory, /"destination_full"/);
});

test("legacy seven-box labels remain valid until the two new big chests are ready", () => {
  assert.match(rules, /LegacyFarmLabel = "农务·种子采集"/);
  assert.match(rules, /LegacyCollectionLabel = "苏苏的收藏品"/);
  assert.match(inventory, /HouseholdRules\.ExpandTargetLabels\(entry\.Label\)/);
  assert.match(rules, /yield return SeedLabel/);
  assert.match(rules, /yield return CropLabel/);
  assert.match(rules, /yield return EquipmentLabel/);
  assert.match(rules, /yield return CollectionLabel/);
});

test("household withdrawal moves items straight from labeled chests to Susu's backpack", () => {
  assert.match(router, /\["\/companion\/household\/withdraw"\] = householdWithdraw/);
  assert.match(source, /_householdInventory!\.Withdraw\(farmer, query, requested\)/);
  assert.match(inventory, /farmer\.addItemToInventory\(transfer\)/);
  assert.match(inventory, /candidate\.Item\.Stack -= accepted/);
  assert.match(inventory, /candidate\.Chest\.Items\.Remove\(candidate\.Item\)/);
  assert.match(inventory, /moved < Math\.Min\(requested, available\)/);
});

test("received items auto-store while following, but wait for menus and events", () => {
  assert.match(source, /AutoOrganizeCompanionInventory\(e\)/);
  assert.match(source, /Context\.IsMainPlayer/);
  assert.match(source, /_companionHouseholdOrganizePending/);
  assert.match(source, /e\.Added\.Any\(item => item != null && !HouseholdRules\.ShouldKeepInPlayerInventory\(item\)\)/);
  assert.match(source, /Game1\.player\.freeSpotsInInventory\(\) <= 1/);
  assert.match(source, /Game1\.activeClickableMenu != null/);
  assert.match(source, /Game1\.CurrentEvent != null/);
  assert.doesNotMatch(source, /Game1\.CurrentEvent != null\s*\|\| \(_pathQueue/);
  assert.doesNotMatch(source, /household_auto_stored/);
});

