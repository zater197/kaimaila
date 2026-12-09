/*
 * 服务端文字安全闸门。
 *
 * 这不是“AI 审核”也不替代人工审核，而是所有公屏/游戏文字进入广播前
 * 的第一道确定性规则：明显高风险内容直接拦截；需要判断的内容进入后台
 * 审核队列；正常内容才交给房间或裁判广播。
 *
 * 重要边界：返回给业务层的 displayText 只用于即时广播，审计只保存摘要、
 * 分类和长度，不保存原文，避免把私密狼人密语或敏感文本写进日志/快照。
 */
'use strict';

const crypto = require('crypto');

const BLOCK_TERMS = Object.freeze({
  sexual_explicit: [
    '色情', '淫秽', '卖淫', '嫖娼', '裸聊', '裸照', '成人视频', '色情服务',
    '约炮', '援交', '性交易', '乳交', '口交', '手淫', '自慰', '猥亵', '强奸',
  ],
  fraud: [
    '杀猪盘', '诈骗', '洗钱', '赌博', '博彩', '刷单返利', '高回报稳赚',
    '稳赚不赔', '代充代付',
  ],
  threat: [
    '我要杀了你', '我要弄死你', '砍死你', '炸死你', '自制炸弹', '持刀砍人',
    '杀全家', '灭你全家',
  ],
});

const REVIEW_TERMS = Object.freeze({
  political_sensitive: [
    '政治敏感', '颠覆国家政权', '分裂国家', '暴动', '台独', '港独', '疆独',
    '藏独', '恐怖组织', '炸政府',
  ],
  self_harm: ['自杀', '轻生', '跳楼', '割腕', '不想活了', '结束生命'],
  harassment: ['去死', '傻逼', '婊子', '滚你妈', '操你妈', '妈的'],
});

function normalize(value) {
  return String(value == null ? '' : value)
    .normalize('NFKC')
    // 删除零宽字符和控制字符，降低用不可见字符绕过规则的概率。
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2060\ufeff]/g, '')
    .toLowerCase()
    .replace(/\s+/g, '')
    .slice(0, 500);
}

function displayText(value) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

function digest(value) {
  return crypto.createHash('sha256').update(normalize(value), 'utf8')
    .digest('hex').slice(0, 16);
}

function envTerms(name) {
  return String(process.env[name] || '').split(',')
    .map(normalize).filter(term => term.length >= 2).slice(0, 100);
}

function findTerm(text, groups) {
  for (const [category, terms] of Object.entries(groups)) {
    if (terms.some(term => text.includes(term))) return category;
  }
  return '';
}

function result(action, category, source, reason) {
  const shown = displayText(source);
  return {
    action,
    category,
    reason,
    length: Array.from(shown).length,
    digest: digest(shown),
    displayText: shown,
    userMessage: action === 'block'
      ? '这段内容未通过安全检查，请换一种表达。'
      : '这段内容需要人工审核，暂未发送。',
  };
}

function evaluate(source) {
  const shown = displayText(source);
  const text = normalize(shown);
  if (!text) return result('block', 'empty', shown, '内容为空');

  const customBlock = envTerms('KM_CONTENT_BLOCKLIST');
  const customReview = envTerms('KM_CONTENT_REVIEWLIST');
  if (customBlock.some(term => text.includes(term))) {
    return result('block', 'custom_block', shown, '命中平台拦截规则');
  }
  if (customReview.some(term => text.includes(term))) {
    return result('review', 'custom_review', shown, '命中平台审核规则');
  }

  // “未成年/儿童”本身不是违规内容，只有和明显性相关词同时出现才升级。
  const minor = /(未成年|未满十八|未满18|儿童|幼女|幼男|小学生|初中生|萝莉|正太)/.test(text);
  const minorSexual = /(裸|淫|色情|性交易|约炮|开房|私密照|成人视频|自慰|手淫|猥亵)/.test(text);
  if (minor && minorSexual) return result('block', 'minor_safety', shown, '未成年人相关高风险内容');

  const blocked = findTerm(text, BLOCK_TERMS);
  if (blocked) {
    const reason = blocked === 'sexual_explicit' ? '涉黄/露骨内容'
      : blocked === 'fraud' ? '诈骗或博彩诱导内容' : '暴力威胁内容';
    return result('block', blocked, shown, reason);
  }

  const political = findTerm(text, REVIEW_TERMS);
  if (political) {
    const reason = political === 'political_sensitive' ? '政治敏感内容'
      : political === 'self_harm' ? '自伤风险内容' : '辱骂或骚扰内容';
    return result('review', political, shown, reason);
  }

  return {
    action: 'allow', category: 'allow', reason: '', length: Array.from(shown).length,
    digest: digest(shown), displayText: shown, userMessage: '',
  };
}

module.exports = { normalize, displayText, digest, evaluate };
