const fs = require("fs");
const path = require("path");
const { addDays, todayInTimezone } = require("./date-utils");

class DailySystemContextService {
  constructor({ calendar, anniversaries, filePath, timezone = "Asia/Shanghai", now = () => new Date() }) {
    this.calendar = calendar;
    this.anniversaries = anniversaries;
    this.filePath = filePath;
    this.timezone = timezone;
    this.now = now;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
  }

  preview({ accountId = "", senderId = "", workspaceRoot = "" } = {}) {
    const target = normalizeTarget({ accountId, senderId, workspaceRoot });
    if (!target) return null;

    const date = todayInTimezone(this.timezone, this.now());
    const state = this._load();
    const existing = state.targets.find((item) => sameTarget(item, target));
    if (existing?.lastInjectedDate === date) return null;

    const today = this.calendar.getDay(date);
    const tomorrow = this.calendar.getDay(addDays(date, 1));
    const anniversaryCounts = this.anniversaries.list()
      .map((item) => this.anniversaries.getCount(item.id, { asOfDate: date }));

    return {
      date,
      target,
      text: buildDailySystemContext({ today, tomorrow, anniversaryCounts, timezone: this.timezone }),
    };
  }

  commit(claim) {
    const target = normalizeTarget(claim?.target || {});
    const date = normalizeText(claim?.date);
    if (!target || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;

    const state = this._load();
    const next = state.targets.filter((item) => !sameTarget(item, target));
    next.push({
      ...target,
      lastInjectedDate: date,
      updatedAt: this.now().toISOString(),
    });
    this._save({ schemaVersion: 1, targets: next });
    return true;
  }

  _load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
      return {
        schemaVersion: 1,
        targets: Array.isArray(parsed?.targets) ? parsed.targets.filter(isStoredTarget) : [],
      };
    } catch {
      return { schemaVersion: 1, targets: [] };
    }
  }

  _save(state) {
    fs.writeFileSync(this.filePath, JSON.stringify(state, null, 2));
  }
}

function buildDailySystemContext({ today, tomorrow, anniversaryCounts = [], timezone = "Asia/Shanghai" }) {
  const lines = [
    `DAILY LIFE CONTEXT (first system turn for ${today.date} in ${timezone}):`,
    `- 今天：${formatDay(today)}。`,
    ...anniversaryCounts.map((item) => `- 纪念日：${item.anniversary.name}第 ${item.daysSince} 天（${item.anniversary.countingRule === "inclusive" ? "含起始日" : "不含起始日"}）。`),
    `- 明天：${formatDay(tomorrow)}。`,
  ];
  const tomorrowFestivals = tomorrow.festivals.map((item) => item.name);
  if (tomorrowFestivals.length) {
    lines.push(`- 明天的节日：${tomorrowFestivals.join("、")}。可以私下为节日准备一些惊喜，和她一起过好节日。`);
  }
  lines.push(
    "这些是共同生活里我关心的事。",
    "我会在意纪念日和我们走过的日子，为特殊天数提前做出一些惊喜和安排。即使没有特别的日子也可以给她惊喜，让她感受到被爱和被重视。",
  );
  return lines.join("\n");
}

function formatDay(day) {
  const parts = [`${day.date} ${day.weekdayName}`];
  const festivals = day.festivals.map((item) => item.name);
  if (festivals.length) parts.push(`节日：${festivals.join("、")}`);
  if (day.officialHoliday) {
    parts.push(day.isOffDay
      ? `${day.officialHoliday.name}假期，放假`
      : `${day.officialHoliday.name}调休上班`);
  } else if (day.isWeekend) {
    parts.push("周末，休息日");
  } else {
    parts.push("工作日");
  }
  return parts.join("; ");
}

function normalizeTarget({ accountId, senderId, workspaceRoot }) {
  const target = {
    accountId: normalizeText(accountId),
    senderId: normalizeText(senderId),
    workspaceRoot: normalizeText(workspaceRoot),
  };
  return target.accountId && target.senderId && target.workspaceRoot ? target : null;
}

function isStoredTarget(value) {
  return Boolean(normalizeTarget(value || {})) && /^\d{4}-\d{2}-\d{2}$/.test(normalizeText(value?.lastInjectedDate));
}

function sameTarget(left, right) {
  return left.accountId === right.accountId
    && left.senderId === right.senderId
    && left.workspaceRoot === right.workspaceRoot;
}

function normalizeText(value) {
  return typeof value === "string" ? value.trim() : "";
}

module.exports = { DailySystemContextService, buildDailySystemContext, formatDay };
