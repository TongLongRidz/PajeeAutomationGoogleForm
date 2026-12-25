const DEFAULT_FAST_PROMPT_SUFFIX =
  'เป็นคำตอบภายใน 1 Paragraph โดยพร้อมยกตัวอย่างสั้นๆ เข้าใจง่ายมา 1 ตัวอย่างด้วย ไม่ต้องทวนคำถาม';

const DEFAULT_FAST_FILL_FIELDS = [
  {
    id: 'studentId',
    label: 'รหัสประจำตัวนิสิต',
    placeholder: 'เช่น 6610450123',
    value: '',
    keywords: ['รหัสประจำตัวนิสิต', 'รหัสนิสิต', 'รหัสนักศึกษา', 'รหัสประจำตัว', 'student id', 'student code', 'เลขประจำตัว']
  },
  {
    id: 'nameEng',
    label: 'ชื่อ - นามสกุล (อังกฤษ)',
    placeholder: 'เช่น Somchai Jaidee',
    value: '',
    keywords: ['ภาษาอังกฤษ', 'อังกฤษ', 'english', '(eng)', 'eng', 'full name', 'first name', 'name - surname', 'name-surname']
  },
  {
    id: 'nameThai',
    label: 'ชื่อ - นามสกุล (ภาษาไทย)',
    placeholder: 'เช่น สมชาย ใจดี',
    value: '',
    keywords: ['ชื่อ - นามสกุล (ภาษาไทย)', 'ชื่อ-นามสกุล (ภาษาไทย)', 'ภาษาไทย', 'ชื่อ - นามสกุล', 'ชื่อ-นามสกุล', 'ชื่อ นามสกุล', 'ชื่อ-สกุล', 'ชื่อ สกุล', 'ชื่อจริง']
  },
  {
    id: 'phone',
    label: 'เบอร์โทรศัพท์ (ที่ติดต่อได้)',
    placeholder: 'เช่น 0812345678',
    value: '',
    keywords: ['เบอร์โทรศัพท์', 'เบอร์โทร', 'โทรศัพท์', 'เบอร์ติดต่อ', 'หมายเลขโทรศัพท์', 'phone', 'mobile', 'tel']
  },
  {
    id: 'section',
    label: 'หมู่',
    placeholder: 'เช่น 1 หรือ 200',
    value: '',
    keywords: ['หมู่เรียน', 'หมู่', 'กลุ่มเรียน', 'เซค', 'section', 'sec']
  }
];

const DEFAULT_SETTINGS = {
  fastFill: DEFAULT_FAST_FILL_FIELDS,
  promptMode: 'fast',
  fastPromptSuffix: DEFAULT_FAST_PROMPT_SUFFIX,
  customPromptTemplate: '',
  defaultAI: 'gemini',
  stripStudentPrefix: true
};

function normalizeText(str) {
  return (str || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function cleanQuestionText(rawTitle, stripStudentPrefix = true) {
  let text = (rawTitle || '').replace(/\s*\*\s*$/, '').replace(/\s+/g, ' ').trim();
  if (!stripStudentPrefix) return text;
  text = text.replace(/^(?:ข้อ\s*)?\d+\s*[.)\-\s]\s*/i, '');
  const prefixPatterns = [
    /^ให้นิสิต(?:ช่วย|จง|ลอง)?\s*/,
    /^ขอให้นิสิต(?:ช่วย|จง|ลอง)?\s*/,
    /^นิสิต(?:ช่วย|จง|ลอง)?\s*/
  ];
  for (const pattern of prefixPatterns) {
    if (pattern.test(text)) {
      text = text.replace(pattern, '').trim();
      break;
    }
  }
  return text;
}

function buildPrompt(rawTitle, options = {}) {
  const mode = options.promptMode || 'fast';
  const stripPrefix = options.stripStudentPrefix !== false;
  const cleaned = cleanQuestionText(rawTitle, stripPrefix);
  if (mode === 'custom') {
    const customTpl = (options.customPromptTemplate || '').trim();
    if (!customTpl) return cleaned;
    if (customTpl.includes('{question}')) return customTpl.replace(/\{question\}/g, cleaned).trim();
    return `${customTpl} ${cleaned}`.trim();
  }
  const suffix = (options.fastPromptSuffix || DEFAULT_FAST_PROMPT_SUFFIX).trim();
  if (suffix.includes('{question}')) return suffix.replace(/\{question\}/g, cleaned).trim();
  return `${cleaned} ${suffix}`.trim();
}

function matchFastFillField(fieldTitle, fastFillList) {
  const normTitle = normalizeText(fieldTitle);
  if (!normTitle) return null;
  const list = Array.isArray(fastFillList) && fastFillList.length ? fastFillList : DEFAULT_FAST_FILL_FIELDS;
  const ordered = [...list].sort((a, b) => (a.id === 'nameEng' ? -1 : b.id === 'nameEng' ? 1 : 0));
  for (const rule of ordered) {
    const keywords = Array.isArray(rule.keywords)
      ? rule.keywords
      : String(rule.keywords || '').split(',').map((k) => k.trim()).filter(Boolean);
    for (const kw of keywords) {
      const normKw = normalizeText(kw);
      if (!normKw) continue;
      if (/^[a-z]+$/.test(normKw) && normKw.length <= 3) {
        if (new RegExp(`(^|[^a-z])${normKw}([^a-z]|$)`, 'i').test(normTitle)) return rule;
      } else if (normTitle.includes(normKw)) {
        return rule;
      }
    }
  }
  return null;
}

function classifyFields(scannedFields, settings) {
  const merged = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  return (scannedFields || []).map((field, index) => {
    const matchedRule = matchFastFillField(field.title, merged.fastFill);
    const isTextLike = field.type === 'text' || field.type === 'textarea';
    let category = 'manual';
    let value = '';
    let matchedRuleId = null;
    if (matchedRule) {
      category = 'fast_fill';
      value = matchedRule.value || '';
      matchedRuleId = matchedRule.id;
    } else if (isTextLike) {
      category = 'ai_question';
    } else {
      category = 'choice';
    }
    return {
      ...field,
      index,
      category,
      matchedRuleId,
      matchedRuleLabel: matchedRule ? matchedRule.label : null,
      cleanedQuestion: cleanQuestionText(field.title, merged.stripStudentPrefix),
      promptMode: merged.promptMode,
      prompt: category === 'ai_question' ? buildPrompt(field.title, merged) : '',
      value
    };
  });
}

export default {
  DEFAULT_FAST_PROMPT_SUFFIX,
  DEFAULT_FAST_FILL_FIELDS,
  DEFAULT_SETTINGS,
  normalizeText,
  cleanQuestionText,
  buildPrompt,
  matchFastFillField,
  classifyFields
};
