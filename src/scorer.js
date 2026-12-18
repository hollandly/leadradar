// 四维意向评分：关键词匹配(35) + 需求明确(30) + 时效(20) + 联系方式(15)
// 规则引擎版（无需 LLM 即可运行），后续可接入 LLM 增强

const BUY_INTENT = ['找', '求', '推荐', '哪里有', '谁家', '求购', '想找', '需要', '采购', '询价', '报价', '合作', '联系'];
const URGENT = ['急', '今天', '明天', '月底', '尽快', '马上', '立刻', '当天', '本周', '现货', '现车'];
const EXCLUDE = ['招聘', '加盟', '代理招商', '免费领取', '点击链接', '加群', '兼职刷单', '培训'];

function containsAny(text, words) {
  return words.filter(w => text.includes(w));
}

function scoreLead(item, keywords) {
  const text = (item.content || '').toString();
  const low = text.toLowerCase();

  // 排除项：命中直接压低
  if (containsAny(text, EXCLUDE).length > 0) {
    return { score: 0, kw: 0, intent: 0, time: 0, contact: 0, confidence: 0.95, rejected: true };
  }

  // ① 关键词匹配度 0-35
  const inc = (keywords || '').split(/[,，]/).map(s => s.trim()).filter(Boolean);
  const hits = inc.filter(k => low.includes(k.toLowerCase()));
  const kw = Math.min(35, Math.round((hits.length / Math.max(1, Math.min(inc.length, 3))) * 35));

  // ② 需求明确程度 0-30（购买意图词 + 具体数字/规格）
  const intentHits = containsAny(text, BUY_INTENT);
  const hasNumber = /\d+(\.\d+)?\s*(平|吨|台|件|人|天|公里|元|万|个)/.test(text);
  let intent = Math.min(30, intentHits.length * 9 + (hasNumber ? 8 : 0));
  if (intentHits.length === 0 && !hasNumber) intent = 6;

  // ③ 时效与新鲜度 0-20（发布时间 + 紧急词）
  const urgentHits = containsAny(text, URGENT);
  let time = 12; // 默认中等
  if (item.published_at) {
    const pub = new Date(item.published_at.replace(/-/g, '/'));
    if (!isNaN(pub.getTime())) {
      const hours = (Date.now() - pub.getTime()) / 3600000;
      if (hours <= 1) time = 18;
      else if (hasNumber && hours <= 6) time = 16;
      else if (hours <= 24) time = 14;
      else if (hours <= 72) time = 10;
      else time = 6;
    }
  }
  time = Math.min(20, time + urgentHits.length * 4);

  // ④ 联系方式可得性 0-15
  const hasPhone = /1[3-9]\d{9}/.test(text);
  const hasWechat = /微信|weixin|vx|v信|加v/i.test(text);
  const hasContactHint = /私信|联系|电话|留言|主页/.test(text);
  const contact = item.contact ? 15 : (hasPhone ? 13 : (hasNumber || hasWechat || hasContactHint ? 10 : 4));

  const score = Math.min(100, kw + intent + time + contact);
  const confidence = Math.min(0.98, 0.62 + Math.min(0.2, hits.length * 0.05) + (hasNumber ? 0.06 : 0));

  return {
    score, kw, intent, time, contact, confidence,
    hits, rejected: false
  };
}

function level(score) {
  if (score >= 80) return { label: '高意向', cls: 'high' };
  if (score >= 60) return { label: '中意向', cls: 'mid' };
  return { label: '低意向', cls: 'low' };
}

module.exports = { scoreLead, level };
