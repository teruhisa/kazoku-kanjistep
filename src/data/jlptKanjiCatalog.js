/**
 * Single-responsibility data module: JLPT Kanji Track Catalog (N5–N2 Elementary-Verified Pool).
 *
 * Maps standard JLPT kanji levels strictly onto characters that have verified reading/writing
 * exercises and KanjiVG stroke data in the application's 1,026-kanji core dataset.
 * Designed for seamless future expansion to non-elementary N2/N1 Jōyō kanji.
 */

import mextData from './mextGrades.js';

const MEXT_SET = new Set(Object.keys(mextData.kanjiToGrade || {}));

// Classic JLPT N5 core kanji (~103 standard characters, 100% verified in core pool)
const RAW_N5 = [
  '一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '百', '千', '万', '円',
  '日', '月', '火', '水', '木', '金', '土', '年', '時', '分', '半', '毎', '今', '週',
  '午', '前', '後', '間', '先', '生', '学', '校', '人', '男', '女', '子', '父', '母',
  '友', '名', '大', '小', '中', '長', '高', '安', '新', '古', '多', '少', '白', '赤',
  '青', '上', '下', '左', '右', '外', '内', '北', '南', '東', '西', '山', '川', '田',
  '天', '気', '雨', '電', '車', '道', '駅', '社', '店', '国', '語', '本', '文', '書',
  '読', '話', '聞', '見', '行', '来', '帰', '入', '出', '立', '休', '食', '飲', '買',
  '何', '口', '目', '耳', '手', '足', '花', '魚', '空', '会',
];

// Classic JLPT N4 kanji (elementary-verified core)
const RAW_N4 = [
  '音', '歌', '画', '漢', '字', '英', '紙', '図', '館', '室', '堂', '教', '習', '勉',
  '強', '試', '験', '題', '問', '答', '知', '思', '考', '意', '味', '心', '体', '頭',
  '顔', '首', '声', '力', '元', '病', '院', '薬', '医', '者', '家', '族', '親', '兄',
  '姉', '弟', '妹', '自', '分', '私', '主', '世', '界', '地', '方', '場', '所', '屋',
  '県', '市', '町', '村', '区', '都', '京', '森', '林', '池', '海', '風', '雪', '春',
  '夏', '秋', '冬', '朝', '昼', '夕', '夜', '晩', '曜', '去', '昨', '明', '早', '近',
  '遠', '広', '低', '短', '重', '軽', '強', '弱', '暗', '黒', '茶', '銀', '色', '光',
  '正', '同', '別', '特', '急', '悪', '好', '楽', '真', '起', '寝', '歩', '走', '止',
  '待', '持', '使', '作', '開', '閉', '始', '終', '送', '切', '貸', '借', '売', '着',
  '洗', '動', '働', '運', '転', '乗', '降', '通', '進', '集', '住', '建', '写', '映',
  '旅', '料', '理', '肉', '牛', '鳥', '犬', '虫', '草', '米', '菜', '飯', '茶', '品',
  '物', '服', '洋', '和', '台', '門', '戸', '窓', '橋', '港', '船', '飛', '機', '工',
  '業', '員', '仕', '事', '用', '度', '回', '番', '号', '代', '計', '発', '言', '説',
  '質', '注', '究', '研', '産', '銀', '不', '有', '無', '死', '去', '化',
];

// Classic JLPT N3 kanji (elementary-verified core)
const RAW_N3 = [
  '政', '議', '民', '連', '対', '部', '合', '法', '定', '実', '戦', '経', '済', '関',
  '係', '決', '全', '表', '最', '現', '調', '当', '約', '首', '相', '要', '制', '治',
  '務', '成', '期', '取', '機', '平', '和', '加', '受', '続', '進', '数', '記', '初',
  '指', '権', '支', '報', '告', '解', '放', '資', '格', '変', '常', '態', '情', '感',
  '覚', '想', '像', '信', '認', '識', '判', '断', '選', '挙', '結', '果', '必', '須',
  '求', '望', '希', '願', '夢', '努', '満', '足', '幸', '福', '喜', '悲', '笑', '泣',
  '怒', '驚', '困', '苦', '難', '易', '単', '純', '複', '雑', '詳', '細', '確', '実',
  '完', '成', '功', '敗', '勝', '負', '競', '争', '協', '助', '救', '守', '護', '防',
  '危', '険', '安', '全', '健', '康', '命', '活', '育', '養', '老', '若', '男', '女',
  '夫', '妻', '息', '娘', '孫', '祖', '客', '席', '礼', '祝', '祭', '仏', '神', '寺',
  '城', '宮', '殿', '園', '庭', '畑', '牧', '農', '漁', '商', '貿', '税', '費', '価',
  '値', '額', '貯', '蔵', '資', '産', '財', '宝', '富', '貧', '給', '料', '賞', '賃',
  '職', '勤', '労', '役', '係', '長', '副', '課', '隊', '団', '組', '織', '会', '議',
  '案', '件', '例', '規', '則', '律', '禁', '許', '可', '否', '反', '賛', '批', '評',
  '論', '談', '述', '伝', '届', '配', '郵', '便', '局', '電', '信', '放', '送', '演',
  '劇', '舞', '芸', '術', '美', '絵', '図', '形', '線', '点', '面', '角', '丸', '円',
  '球', '直', '曲', '横', '縦', '斜', '深', '浅', '厚', '薄', '太', '細', '丸', '固',
  '柔', '熱', '冷', '温', '涼', '寒', '暑', '暖', '晴', '曇', '霧', '霜', '氷', '波',
  '潮', '流', '泳', '浮', '沈', '深', '湖', '河', '泉', '岸', '島', '谷', '岩', '石',
  '砂', '鉄', '銅', '鉱', '油', '炭', '燃', '煙', '灰', '星', '光', '影', '鏡', '灯',
  '照', '暗', '昼', '夜', '季', '節', '候', '歴', '史', '紀', '世', '昔', '昨', '翌',
  '未', '来', '過', '現', '在', '永', '久', '瞬', '秒', '速', '遅', '早', '急', '忙',
  '静', '騒', '鳴', '呼', '叫', '談', '語', '訳', '詞', '句', '章', '節', '冊', '巻',
  '版', '刷', '印', '録', '誌', '報', '告', '掲', '示', '展', '覧', '観', '察', '測',
  '量', '算', '倍', '割', '率', '比', '較', '差', '残', '余', '増', '減', '加', '除',
  '乗', '満', '欠', '空', '閉', '開', '張', '広', '狭', '伸', '縮', '曲', '折', '破',
  '壊', '修', '治', '直', '整', '備', '具', '器', '械', '装', '置', '設', '築', '造',
  '製', '産', '発', '明', '見', '探', '捜', '訪', '問', '招', '待', '迎', '送',
  '導', '引', '押', '抜', '刺', '打', '投', '拾', '捨', '置', '並', '積', '載', '運',
  '移', '動', '転', '回', '返', '戻', '寄', '集', '散', '別', '離', '接', '続', '結',
  '連', '交', '換', '替', '代', '変', '改', '革', '新', '旧', '古', '老', '幼', '童',
  '児', '徒', '師', '匠', '士', '兵', '将', '王', '皇', '帝', '臣', '民', '衆', '群',
  '類', '種', '属', '性', '質', '量', '度', '程', '極', '限', '界', '境', '域', '区',
  '帯', '列', '層', '段', '階', '級', '位', '格', '座', '席', '番', '順', '序', '次',
];

function buildDisjointJlptLevels() {
  const seen = new Set();
  const takeUniqueMext = (rawList) => {
    const out = [];
    for (const ch of rawList) {
      if (typeof ch !== 'string' || ch.length !== 1) continue;
      if (!MEXT_SET.has(ch) || seen.has(ch)) continue;
      seen.add(ch);
      out.push(ch);
    }
    return Object.freeze(out);
  };

  const N5 = takeUniqueMext(RAW_N5);
  const N4 = takeUniqueMext(RAW_N4);
  const N3 = takeUniqueMext(RAW_N3);

  // N2 (Elementary-Verified Bridge): remaining MEXT elementary kanji not yet assigned to N5–N3,
  // giving overseas learners full access to all 1,026 KanjiVG-verified kanji across N5–N2!
  const remaining = [];
  for (const ch of Object.keys(mextData.kanjiToGrade || {})) {
    if (!seen.has(ch)) {
      seen.add(ch);
      remaining.push(ch);
    }
  }
  const N2 = Object.freeze(remaining);

  return Object.freeze({ N5, N4, N3, N2 });
}

export const JLPT_LEVELS = Object.freeze(['N5', 'N4', 'N3', 'N2']);

export const JLPT_KANJI_BY_LEVEL = buildDisjointJlptLevels();

export const JLPT_LEVEL_METADATA = Object.freeze({
  N5: Object.freeze({
    level: 'N5',
    order: 1,
    furiganaGrade: 1,
    labelJa: 'JLPT N5（入門）',
    labelEn: 'JLPT N5 (Starter)',
    shortJa: 'N5',
    shortEn: 'N5',
    descriptionJa: '数字・曜日・学校・自然など、はじめて学ぶ基本漢字',
    descriptionEn: 'Essential starter kanji: numbers, dates, family, school & nature',
  }),
  N4: Object.freeze({
    level: 'N4',
    order: 2,
    furiganaGrade: 2,
    labelJa: 'JLPT N4（基礎）',
    labelEn: 'JLPT N4 (Basic)',
    shortJa: 'N4',
    shortEn: 'N4',
    descriptionJa: '毎日の会話・旅行・学校生活でよく使う基礎漢字',
    descriptionEn: 'Everyday basic kanji for daily life, travel, and home conversation',
  }),
  N3: Object.freeze({
    level: 'N3',
    order: 3,
    furiganaGrade: 3,
    labelJa: 'JLPT N3（中級）',
    labelEn: 'JLPT N3 (Intermediate)',
    shortJa: 'N3',
    shortEn: 'N3',
    descriptionJa: 'ニュースや本を読むための日常・社会・表現の漢字',
    descriptionEn: 'Intermediate kanji for reading stories, school topics, and daily news',
  }),
  N2: Object.freeze({
    level: 'N2',
    order: 4,
    furiganaGrade: 5,
    labelJa: 'JLPT N2（応用・教育漢字完走）',
    labelEn: 'JLPT N2 (Upper · Core Bridge)',
    shortJa: 'N2',
    shortEn: 'N2',
    descriptionJa: 'N5〜N3以外の教育漢字すべてを網羅するステップアップ漢字',
    descriptionEn: 'Upper-level bridge completing all 1,026 core KanjiVG-verified kanji',
  }),
});

const KANJI_TO_JLPT_LEVEL = new Map();
for (const lv of JLPT_LEVELS) {
  for (const ch of JLPT_KANJI_BY_LEVEL[lv]) {
    KANJI_TO_JLPT_LEVEL.set(ch, lv);
  }
}

export function getJlptLevelForKanji(char) {
  return KANJI_TO_JLPT_LEVEL.get(char) || null;
}
