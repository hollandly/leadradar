// 四维意向评分：关键词匹配 + 需求明确 + 时效新鲜度 + 联系方式可得性
// 默认权重 35/30/20/15，可通过「意向模型」页面调整（总和 100），规则引擎版无需 LLM 即可运行
const DEFAULT_WEIGHTS = { kw: 35, intent: 30, time: 20, contact: 15 };

const BUY_INTENT = ['找', '求', '推荐', '哪里有', '谁家', '求购', '想找', '需要', '采购', '询价', '报价', '合作', '联系'];
const URGENT = ['急', '今天', '明天', '月底', '尽快', '马上', '立刻', '当天', '本周', '现货', '现车'];
const EXCLUDE = ['招聘', '加盟', '代理招商', '免费领取', '点击链接', '加群', '兼职刷单', '培训'];

function containsAny(text, words) {
  return words.filter(w => text.includes(w));
}

// 权重归一化：非法输入回退默认值；总和不等于 100 时按比例缩放补齐
function normalizeWeights(w) {
  const src = w && typeof w === 'object' ? w : {};
  const out = {};
  for (const k of Object.keys(DEFAULT_WEIGHTS)) {
    const n = Number(src[k]);
    out[k] = Number.isFinite(n) && n >= 0 ? Math.round(n) : DEFAULT_WEIGHTS[k];
  }
  const sum = out.kw + out.intent + out.time + out.contact;
  if (sum <= 0) return Object.assign({}, DEFAULT_WEIGHTS);
  if (sum !== 100) {
    // 以 kw 吸收舍入误差，保证总分仍为 100
    const scaled = {};
    let acc = 0;
    for (const k of ['intent', 'time', 'contact']) { scaled[k] = Math.round(out[k] * 100 / sum); acc += scaled[k]; }
    scaled.kw = Math.max(0, 100 - acc);
    return scaled;
  }
  return out;
}

function scoreLead(item, keywords, opts = {}) {
  const text = (item.content || '').toString();
  const low = text.toLowerCase();
  const W = normalizeWeights(opts.weights);
  const excludeAds = opts.excludeAds !== false;

  // 排除项（广告/招聘/加盟等）：命中直接判为无效
  if (excludeAds && containsAny(text, EXCLUDE).length > 0) {
    return { score: 0, kw: 0, intent: 0, time: 0, contact: 0, confidence: 0.95, rejected: true };
  }

  // ① 关键词匹配度 0 ~ W.kw
  const inc = (keywords || '').split(/[,，]/).map(s => s.trim()).filter(Boolean);
  const hits = inc.filter(k => low.includes(k.toLowerCase()));
  const kw = Math.round(Math.min(W.kw, (hits.length / Math.max(1, Math.min(inc.length, 3))) * W.kw));

  // ② 需求明确程度 0 ~ W.intent（购买意图词 + 具体数字/规格）
  const intentHits = containsAny(text, BUY_INTENT);
  const hasNumber = /\d+(\.\d+)?\s*(平|吨|台|件|人|天|公里|元|万|个)/.test(text);
  let intent = Math.min(W.intent, intentHits.length * Math.round(W.intent * 0.3) + (hasNumber ? Math.round(W.intent * 0.267) : 0));
  if (intentHits.length === 0 && !hasNumber) intent = Math.round(W.intent * 0.2);

  // ③ 时效与新鲜度 0 ~ W.time（发布时间 + 紧急词）
  const urgentHits = containsAny(text, URGENT);
  let timeRatio = 0.6; // 默认中等
  if (item.published_at) {
    const pub = new Date(String(item.published_at).replace(/-/g, '/'));
    if (!isNaN(pub.getTime())) {
      const hours = (Date.now() - pub.getTime()) / 3600000;
      if (hours <= 1) timeRatio = 0.9;
      else if (hasNumber && hours <= 6) timeRatio = 0.8;
      else if (hours <= 24) timeRatio = 0.7;
      else if (hours <= 72) timeRatio = 0.5;
      else timeRatio = 0.3;
    }
  }
  const time = Math.min(W.time, Math.round(W.time * timeRatio) + urgentHits.length * Math.round(W.time * 0.2));

  // ④ 联系方式可得性 0 ~ W.contact
  const hasPhone = /1[3-9]\d{9}/.test(text);
  const hasWechat = /微信|weixin|vx|v信|加v/i.test(text);
  const hasContactHint = /私信|联系|电话|留言|主页/.test(text);
  const cRatio = item.contact ? 1 : (hasPhone ? 0.87 : (hasNumber || hasWechat || hasContactHint ? 0.67 : 0.27));
  const contact = Math.round(W.contact * cRatio);

  const score = Math.min(100, kw + intent + time + contact);
  const confidence = Math.min(0.98, 0.62 + Math.min(0.2, hits.length * 0.05) + (hasNumber ? 0.06 : 0));

  return {
    score, kw, intent, time, contact, confidence,
    hits, rejected: false,
  };
}

function level(score) {
  if (score >= 80) return { label: '高意向', cls: 'high' };
  if (score >= 60) return { label: '中意向', cls: 'mid' };
  return { label: '低意向', cls: 'low' };
}

module.exports = { scoreLead, level, normalizeWeights, DEFAULT_WEIGHTS };
