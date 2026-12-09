const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const source = fs.readFileSync(
  path.join(__dirname, "..", "NagiBridge-main", "ModEntry.cs"),
  "utf8",
);

test("NagiBridge reads DialogueBox response arrays and exposes their text", () => {
  assert.match(source, /GetDialogueResponses\(DialogueBox dialogueBox\)/);
  assert.match(source, /new\[\] \{ "responses", "dialogueResponses" \}/);
  assert.match(source, /is IEnumerable<Response> responses/);
  assert.doesNotMatch(source, /responsesField\?\.GetValue\(db\) as List<Response>/);
  assert.match(source, /key = r\.responseKey/);
  assert.match(source, /text = r\.responseText/);
});

test("NagiBridge selects a dialogue response before clicking and verifies advancement", () => {
  assert.match(source, /TryChooseDialogueResponse\(DialogueBox dialogueBox, int option/);
  assert.match(source, /dialogueBox\.performHoverAction\(bounds\.Center\.X, bounds\.Center\.Y\)/);
  assert.match(source, /dialogueBox\.receiveLeftClick\(bounds\.Center\.X, bounds\.Center\.Y\)/);
  assert.match(source, /var advanced = !ReferenceEquals\(currentMenu, db\)/);
  assert.match(source, /verificationPending = !advanced/);
});

test("generic confirm uses the selected dialogue response or the first visible option", () => {
  assert.match(source, /var selected = GetSelectedDialogueResponse\(dialogueBox\)/);
  assert.match(source, /selected >= 0 && selected < responses\.Count \? selected : 0/);
});
