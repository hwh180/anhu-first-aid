export const SCENE_DATA = Object.freeze([
  { id: 'brand', eyebrow: '', title: '安护 · 急救通', tagline: '让急救准备更清楚，让就医过程少一点慌乱', body: '把急救知识、就医路径和费用预期整理成清楚、易用的准备，陪你从容应对每一刻。', durationMs: 11000, links: [] },
  { id: 'problem', eyebrow: '你在这里可以体验到', title: '急救科普 / 就医导航 / 费用测算 / 急救游戏（待开发）', body: '项目把急救知识、就医路径、费用预期和急救游戏整理为清楚、易读、低操作负担的步骤与体验。', durationMs: 12000, links: [] },
  { id: 'knowledge', eyebrow: '急救科普', title: '看场景，懂急救', body: '用场景化知识卡、风险提醒和操作步骤帮助用户在生活中完成准备。', durationMs: 12000, links: [{ label: '打开急救科普', href: 'https://hwh180.github.io/anhu-first-aid/kb/knowledge.html' }] },
  { id: 'navigation', eyebrow: '就医导航', title: '就医不再慌乱', body: '把位置、情况、医院选择、到院流程和家人通知组织成连续步骤。', durationMs: 12000, links: [{ label: '打开就医导航', href: 'https://hwh180.github.io/anhu-first-aid/navigation.html' }] },
  { id: 'cost', eyebrow: '费用测算', title: '算清每一笔费用', body: '拍照识别或手动录入，快速看到总费用、医保支付与个人自付。', durationMs: 12000, links: [{ label: '打开费用测算', href: 'https://hwh180.github.io/anhu-first-aid/calc/index.html' }] },
  { id: 'summary', eyebrow: '安护·急救通', title: '急救常识并不稀缺 稀缺的是事前的准备', body: '安护 · 急救通把关键知识和就医辅助放到一个温暖、清楚、容易使用的网站中。', durationMs: 12000, links: [
    { label: '进入网站', href: 'https://hwh180.github.io/anhu-first-aid/', primary: true },
    { label: '急救科普', href: 'https://hwh180.github.io/anhu-first-aid/kb/knowledge.html' },
    { label: '就医导航', href: 'https://hwh180.github.io/anhu-first-aid/navigation.html' },
    { label: '费用测算', href: 'https://hwh180.github.io/anhu-first-aid/calc/index.html' },
    { label: '急救游戏', href: '', disabled: true }
  ] }
].map((scene) => {
  scene.links.forEach(Object.freeze);
  Object.freeze(scene.links);
  return Object.freeze(scene);
}));
