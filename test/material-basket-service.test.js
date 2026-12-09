const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  MaterialBasketService,
  MaterialBasketStore,
  inferMaterialType,
  inferSourceKind,
} = require("../src/services/material-basket-service");

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cyberboss-material-basket-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, "material-basket.json");
  return {
    dir,
    filePath,
    service: new MaterialBasketService({
      store: new MaterialBasketStore({ filePath }),
    }),
  };
}

test("material basket persists what 苏苏 handed over together with her note and origin", (t) => {
  const { filePath, service } = fixture(t);
  const item = service.put({
    source: "https://example.com/listen/our-song",
    type: "music",
    title: "今晚一起听的歌",
    note: "我喜欢第二段进来的那一下。",
  }, {
    context: {
      senderId: "susu",
      channelId: "weixin",
      threadId: "thread-1",
      provider: "codex",
    },
    nowMs: Date.parse("2026-10-04T20:00:00+08:00"),
  });

  const reloaded = new MaterialBasketService({
    store: new MaterialBasketStore({ filePath }),
  }).list();

  assert.equal(reloaded.totalCount, 1);
  assert.equal(reloaded.counts.unread, 1);
  assert.equal(reloaded.items[0].id, item.id);
  assert.equal(reloaded.items[0].note, "我喜欢第二段进来的那一下。");
  assert.equal(reloaded.items[0].origin.senderId, "susu");
  assert.equal(reloaded.items[0].origin.threadId, "thread-1");
});

test("material basket infers transport and common material types", () => {
  assert.equal(inferSourceKind("https://example.com/article"), "url");
  assert.equal(inferSourceKind("C:\\inbox\\paper.pdf"), "local_file");
  assert.equal(inferMaterialType("https://example.com/article"), "webpage");
  assert.equal(inferMaterialType("https://example.com/song.mp3?token=temporary"), "music");
  assert.equal(inferMaterialType("C:\\inbox\\paper.pdf"), "document");
  assert.equal(inferMaterialType("C:\\inbox\\clip.mp4"), "video");
  assert.equal(inferMaterialType("C:\\inbox\\song.flac"), "music");
  assert.equal(inferMaterialType("C:\\inbox\\photo.webp"), "image");
});

test("taking without an id picks the oldest unread item and never marks it done", (t) => {
  const { service } = fixture(t);
  const first = service.put({ source: "C:\\inbox\\first.pdf" }, { nowMs: 1000 });
  const second = service.put({ source: "C:\\inbox\\second.mp4" }, { nowMs: 2000 });

  const taken = service.take({}, 3000);
  const listed = service.list({ status: "all" });

  assert.equal(taken.id, first.id);
  assert.equal(taken.status, "picked");
  assert.equal(taken.doneAt, "");
  assert.equal(listed.counts.picked, 1);
  assert.equal(listed.counts.unread, 1);
  assert.equal(listed.items.find((item) => item.id === second.id).status, "unread");
});

test("basket items move through honest statuses and remain retrievable", (t) => {
  const { service } = fixture(t);
  const item = service.put({ source: "https://example.com/story", note: "一起看" }, { nowMs: 1000 });
  service.take({ id: item.id }, 2000);
  const done = service.update(item.id, { status: "done", note: "一起看完了" }, 3000);

  assert.equal(done.status, "done");
  assert.equal(done.note, "一起看完了");
  assert.equal(service.list().matchedCount, 0);
  assert.equal(service.list({ status: "done" }).items[0].id, item.id);

  const archived = service.update(item.id, { status: "archived" }, 4000);
  assert.equal(archived.status, "archived");
  assert.equal(service.list({ status: "all" }).totalCount, 1);
});

test("basket refuses invalid types, statuses, and corrupt state instead of silently replacing it", (t) => {
  const { filePath, service } = fixture(t);
  assert.throws(() => service.put({ source: "something", type: "song" }), /Basket type/);

  const item = service.put({ source: "something", type: "other" });
  assert.throws(() => service.update(item.id, { status: "deleted" }), /Basket status/);

  fs.writeFileSync(filePath, "{ broken json", "utf8");
  assert.throws(() => service.list(), /could not be read/);
  assert.equal(fs.readFileSync(filePath, "utf8"), "{ broken json");
});
