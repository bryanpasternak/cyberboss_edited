const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  InterestJarService,
  InterestJarStore,
  PRIORITY_WEIGHTS,
  pickWeighted,
} = require("../src/services/interest-jar-service");

function createService(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cyberboss-interest-jar-"));
  const filePath = path.join(dir, "interest-jar.json");
  return {
    dir,
    filePath,
    service: new InterestJarService({
      store: new InterestJarStore({ filePath }),
      random: options.random,
    }),
  };
}

test("interest jar persists possibilities with low, normal, and high priorities", () => {
  const { filePath, service } = createService();
  const item = service.add({
    text: "读那篇关于音乐理解的论文",
    priority: "high",
  }, Date.parse("2026-10-03T10:00:00+08:00"));

  const reloaded = new InterestJarService({
    store: new InterestJarStore({ filePath }),
  }).list({ nowMs: Date.parse("2026-10-03T10:01:00+08:00") });

  assert.equal(item.priority, "high");
  assert.equal(reloaded.totalCount, 1);
  assert.equal(reloaded.availableCount, 1);
  assert.equal(reloaded.items[0].text, "读那篇关于音乐理解的论文");
  assert.equal(reloaded.items[0].availableNow, true);
});

test("future interests stay out of the draw until their available time", () => {
  const { service } = createService({ random: () => 0 });
  const item = service.add({
    text: "周末再慢慢听这张专辑",
    availableAt: "2026-10-04T09:00:00+08:00",
  }, Date.parse("2026-10-03T10:00:00+08:00"));

  assert.equal(service.draw({ nowMs: Date.parse("2026-10-03T23:00:00+08:00") }), null);
  assert.equal(service.list({ nowMs: Date.parse("2026-10-03T23:00:00+08:00") }).availableCount, 0);

  const drawn = service.draw({ nowMs: Date.parse("2026-10-04T09:00:00+08:00") });
  assert.equal(drawn.id, item.id);
  assert.equal(drawn.drawCount, 1);
});

test("priority changes probability weights without becoming a strict order", () => {
  const items = [
    { id: "low", priority: "low" },
    { id: "normal", priority: "normal" },
    { id: "high", priority: "high" },
  ];

  assert.deepEqual(PRIORITY_WEIGHTS, { low: 1, normal: 2, high: 4 });
  assert.equal(pickWeighted(items, () => 0).id, "low");
  assert.equal(pickWeighted(items, () => 0.2).id, "normal");
  assert.equal(pickWeighted(items, () => 0.9).id, "high");
});

test("draw avoids an immediate repeat when another available possibility exists", () => {
  const { service } = createService({ random: () => 0.99 });
  const first = service.add({ text: "低优先度的小事", priority: "low" });
  const second = service.add({ text: "高优先度的小事", priority: "high" });

  assert.equal(service.draw().id, second.id);
  assert.equal(service.draw().id, first.id);
});

test("interest can be postponed, returned to now, rewritten, and explicitly removed", () => {
  const { service } = createService();
  const item = service.add({ text: "看看窗外", priority: "low" });
  const postponed = service.update(item.id, {
    text: "等下雨时看看窗外",
    priority: "normal",
    availableAt: "2026-10-05T20:00:00+08:00",
  });

  assert.equal(postponed.text, "等下雨时看看窗外");
  assert.equal(postponed.priority, "normal");
  assert.equal(postponed.availableAt, "2026-10-05T12:00:00.000Z");

  const returned = service.update(item.id, { availableAt: "" });
  assert.equal(returned.availableAt, "");
  assert.equal(service.remove(item.id).id, item.id);
  assert.equal(service.list().totalCount, 0);
});

test("drawing never deletes or completes an interest", () => {
  const { service } = createService({ random: () => 0 });
  const item = service.add({ text: "写一小段只属于今晚的话" });

  service.draw();
  service.draw();
  const listed = service.list();

  assert.equal(listed.totalCount, 1);
  assert.equal(listed.items[0].id, item.id);
  assert.equal(listed.items[0].drawCount, 2);
});

test("interest jar rejects unknown priorities and invalid availability times", () => {
  const { service } = createService();

  assert.throws(() => service.add({ text: "一件事", priority: "urgent" }), /low, normal, or high/);
  assert.throws(() => service.add({ text: "另一件事", availableAt: "改天" }), /ISO-8601/);
  assert.equal(service.list().totalCount, 0);
});
