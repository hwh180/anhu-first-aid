/* ==========================================================================
   kb/data/injuries.js —— 急救科普唯一数据源（SSOT）
   --------------------------------------------------------------------------
   四张表，全部前端可直读，无构建：
     KB.injuries    伤情主表（唯一存放 steps / dos / donts / tip 的地方）
     KB.scenes      场景表（只放“这个地点特有”的信息 + 预防要点）
     KB.media       媒体表（外键 injuryId，视频是附件不是入口）
     KB.links       场景↔伤情 关系表（多对多）

   约定（改数据前必读）：
     · id 一律英文单数小写，且与 detail.html?id= 的旧 key 用 aliases 兼容
     · level 只能取 self | clinic | emergency，禁止新增级别
     · steps 3–6 条，结构固定 { t: 动作词(≤4字), d: 一句话解释 }
     · 来源四件套齐全：sourceTitle / sourceUrl / reviewer / updatedAt
     · reviewStatus 只能取 draft | reviewed；reviewed 时 reviewer 不得为空
     · 场景页不得复制 steps，只能引用 injuryId —— 防漂移
   ========================================================================== */
window.KB = window.KB || {};

/* ---------------------------------------------------------------- 伤情主表 */
window.KB.injuries = [
  {
    id: 'burn',
    name: '烫伤 / 烧伤',
    aliases: ['burns', '开水烫伤', '热油烫伤', '烧伤'],
    category: '家庭意外',
    sub: '热液、蒸汽、火焰、高温物体',
    level: 'clinic',
    emergencyIf: '面积超过一个手掌、起大水泡，或烫在面部、关节、会阴部，以及电击伤、化学灼伤。',
    steps: [
      { t: '冲', d: '立即用流动冷水冲洗 15–30 分钟，水温以不冰手为宜。越早冲，伤得越浅。' },
      { t: '脱', d: '一边冲一边小心剪开或脱去衣物；已经粘在皮肤上的布料不要硬撕，留在原处。' },
      { t: '泡', d: '疼痛明显可继续浸泡在冷水中，注意保暖；婴幼儿和老人不要泡太久，避免失温。' },
      { t: '盖', d: '用无菌纱布或干净的棉布松散覆盖创面，不要包紧，不要涂任何药膏。' },
      { t: '送', d: '按「立即 120」的判据决定是否就医；需就医时到烧伤科或急诊外科处理。' }
    ],
    dos: ['第一时间用冷水冲，先降温再想别的', '在肿起来之前取下戒指、手表、手镯', '覆盖干净纱布，保持创面清洁'],
    donts: ['涂牙膏、酱油、香油、紫药水', '用冰块直接敷，会加重组织损伤', '挑破水泡，容易感染'],
    tip: '创面发白、焦黑或完全没痛感，说明伤到深层，不要自行处理，立刻拨打 120。',
    sourceTitle: '中国红十字会《现场救护》烫伤处理原则',
    sourceUrl: 'https://www.redcross.org.cn/',
    reviewer: '',                                  /* 待合作机构指定审核人 */
    reviewStatus: 'draft',                         /* draft=内部初稿 / reviewed=已过医学审核 */
    reviewNote: '内部初稿，未经医疗机构审核，不替代专业培训与救治',
    updatedAt: '2026-12'
  },
  {
    id: 'choke',
    name: '噎住 / 气道异物',
    aliases: ['choking', '噎食', '异物卡喉', '窒息'],
    category: '饮食与儿童',
    sub: '食物、果冻、坚果、小玩具',
    level: 'emergency',
    emergencyIf: '完全不能咳嗽、不能说话、面色发紫，或已经意识丧失。',
    steps: [
      { t: '判断', d: '还能咳嗽、能发声，说明气道没完全堵住：鼓励他用力咳，不要拍背、不要灌水。' },
      { t: '呼救', d: '不能咳、不能说话、双手抓喉咙、面色发紫，立刻让旁边的人拨打 120。' },
      { t: '拍背', d: '让他上身前倾，用掌根在两侧肩胛骨中间用力拍击 5 次。' },
      { t: '冲击', d: '无效则做腹部冲击（海姆立克）：拳眼放在肚脐上方两指，快速向内向上冲击 5 次，与拍背交替。' },
      { t: '特殊', d: '1 岁以下婴儿：面朝下托在前臂上拍背 5 次，再翻转做胸部按压 5 次；孕妇和肥胖者改为胸部冲击。' },
      { t: '昏迷', d: '一旦意识丧失，立即放平开始心肺复苏，直到急救人员到达。' }
    ],
    dos: ['先判断还能不能咳嗽，再决定怎么做', '拍背与腹部冲击交替进行', '异物排出后也要就医检查'],
    donts: ['用手去抠喉咙，可能把异物推得更深', '给还能咳嗽的人拍背或灌水', '噎住后喂醋、吞饭团'],
    tip: '完全梗阻的黄金时间只有 4–6 分钟，现场的人就是第一施救者。',
    sourceTitle: '中国红十字会《现场救护》气道异物梗阻处理',
    sourceUrl: 'https://www.redcross.org.cn/',
    reviewer: '',                                  /* 待合作机构指定审核人 */
    reviewStatus: 'draft',                         /* draft=内部初稿 / reviewed=已过医学审核 */
    reviewNote: '内部初稿，未经医疗机构审核，不替代专业培训与救治',
    updatedAt: '2026-12'
  },
  {
    id: 'drown',
    name: '溺水',
    aliases: ['drowning', '落水', '淹溺'],
    category: '水域安全',
    sub: '泳池、河湖、家中水桶',
    level: 'emergency',
    emergencyIf: '被救上岸后没有呼吸、没有反应，或意识模糊、剧烈咳嗽、口唇发紫。',
    steps: [
      { t: '呼救', d: '大声呼救并拨打 120。不熟悉水性的人绝不盲目下水，每年都有施救者一起溺亡的案例。' },
      { t: '借物', d: '抛救生圈、绳索、空水瓶、长杆，在岸上把人拖回来，自己保持低重心、抓稳固定物。' },
      { t: '上岸', d: '多人协作把人抬上岸，先判断意识和呼吸，清理口鼻可见的泥沙水草。' },
      { t: '复苏', d: '无呼吸无反应，立即心肺复苏：先给 2 次人工呼吸，再按压 30 次，循环进行。' },
      { t: '送医', d: '即使救醒、能说话，也必须送医观察，警惕肺部迟发损伤（二次溺水）。' }
    ],
    dos: ['优先岸上救援，抛物、伸杆、拉绳', '先开放气道、做人工呼吸', '给获救者保暖并送医'],
    donts: ['倒挂控水、按压腹部排水，会耽误复苏', '不会游泳直接跳水救人', '救上岸就让人回家休息'],
    tip: '溺水的核心问题是缺氧，控水没有任何意义，尽快恢复通气才是关键。',
    sourceTitle: '中国红十字会《现场救护》淹溺急救原则',
    sourceUrl: 'https://www.redcross.org.cn/',
    reviewer: '',                                  /* 待合作机构指定审核人 */
    reviewStatus: 'draft',                         /* draft=内部初稿 / reviewed=已过医学审核 */
    reviewNote: '内部初稿，未经医疗机构审核，不替代专业培训与救治',
    updatedAt: '2026-12'
  },
  {
    id: 'electric',
    name: '触电 / 电击伤',
    aliases: ['shock', 'electric-shock', '电击伤', '漏电'],
    category: '用电安全',
    sub: '插座、电线、家用电器',
    level: 'emergency',
    emergencyIf: '触电后意识丧失、呼吸心跳停止，或皮肤出现焦黑、灼伤。',
    steps: [
      { t: '断电', d: '第一时间拉闸、拔掉插头。找不到开关时，用干燥木棍、塑料板、厚书本挑开电线。' },
      { t: '脱离', d: '确认自己站在干燥绝缘物上，再把人移离电源；绝不用手直接拉，也不要用湿的东西。' },
      { t: '呼救', d: '无反应、无呼吸，立即让人拨打 120，同时开始心肺复苏。' },
      { t: '处理', d: '电灼伤用干净敷料覆盖，不要涂药、不要挑破水泡。' },
      { t: '送医', d: '所有电击伤都要就医检查：体表伤口小，深部肌肉和心脏可能已经受损。' }
    ],
    dos: ['先断电，再接近伤者', '用干燥的绝缘物挑开电线', '心跳停止立即心肺复苏'],
    donts: ['徒手去拉触电的人', '用水泼向电器或伤者', '只处理表面伤口不去医院'],
    tip: '高压电（户外电箱、铁路接触网）要保持 10 米以上距离，等专业人员断电后再施救。',
    sourceTitle: '中国红十字会《现场救护》电击伤处理原则',
    sourceUrl: 'https://www.redcross.org.cn/',
    reviewer: '',                                  /* 待合作机构指定审核人 */
    reviewStatus: 'draft',                         /* draft=内部初稿 / reviewed=已过医学审核 */
    reviewNote: '内部初稿，未经医疗机构审核，不替代专业培训与救治',
    updatedAt: '2026-12'
  },
  {
    id: 'heat',
    name: '中暑',
    aliases: ['heatstroke', '热射病', '日射病', '热衰竭'],
    category: '户外与运动',
    sub: '高温、暴晒、闷热环境',
    level: 'clinic',
    emergencyIf: '意识模糊、抽搐、昏迷，体温超过 40℃，或皮肤干热无汗。',
    steps: [
      { t: '转移', d: '立刻移到阴凉通风处，平卧并抬高下肢，解开衣领、腰带。' },
      { t: '降温', d: '用冷水毛巾擦拭颈部、腋下、大腿根，配合扇风。降温要快，这是最关键的一步。' },
      { t: '补水', d: '神志清醒的人小口喝淡盐水或运动饮料；不要一次猛灌大量白开水。' },
      { t: '呼救', d: '出现意识模糊、抽搐、体温超过 40℃，按热射病处理，立即拨打 120。' },
      { t: '转运', d: '等待救援时持续降温，不要给退烧药，也不要掐人中。' }
    ],
    dos: ['先转移到阴凉处再处理', '冷水擦拭大血管经过的部位', '清醒时少量多次补淡盐水'],
    donts: ['只喝大量白开水，可能加重低钠', '用酒精擦浴，儿童尤其危险', '掐人中、灌藿香正气水当治疗'],
    tip: '热射病死亡率很高，从出现意识异常到送医的每一分钟都在影响结果。',
    sourceTitle: '中国红十字会《现场救护》中暑处理原则',
    sourceUrl: 'https://www.redcross.org.cn/',
    reviewer: '',                                  /* 待合作机构指定审核人 */
    reviewStatus: 'draft',                         /* draft=内部初稿 / reviewed=已过医学审核 */
    reviewNote: '内部初稿，未经医疗机构审核，不替代专业培训与救治',
    updatedAt: '2026-12'
  },
  {
    id: 'sprain',
    name: '扭伤 / 骨折',
    aliases: ['崴脚', '韧带拉伤', '骨裂'],
    category: '运动与跌倒',
    sub: '崴脚、摔倒、运动碰撞',
    level: 'self',
    emergencyIf: '肢体变形、剧痛无法活动、不能负重，或出现麻木、发凉、失去知觉。',
    steps: [
      { t: '停', d: '立即停止活动，不要试着走两步看看。受伤肢体不要再负重。' },
      { t: '冰', d: '48 小时内冰敷，每次 15–20 分钟，中间垫一层布，每隔 2–3 小时一次。' },
      { t: '压', d: '用弹性绷带从远端向近端加压包扎，松紧以能塞进一根手指为宜。' },
      { t: '抬', d: '抬高患肢，高于心脏位置，减轻肿胀。' },
      { t: '送', d: '怀疑骨折时用硬物临时固定，连同上下两个关节一起固定后就医，不要自行复位。' }
    ],
    dos: ['停止活动并抬高患肢', '48 小时内冰敷', '怀疑骨折时先固定再搬运'],
    donts: ['立刻热敷、揉搓、贴膏药', '强行活动或让人搀着走', '自己掰正变形的关节'],
    tip: '怀疑脊柱、颈部或大腿骨折时不要搬动伤者，保持原位等待专业救援。',
    sourceTitle: '中国红十字会《现场救护》软组织损伤与骨折固定',
    sourceUrl: 'https://www.redcross.org.cn/',
    reviewer: '',                                  /* 待合作机构指定审核人 */
    reviewStatus: 'draft',                         /* draft=内部初稿 / reviewed=已过医学审核 */
    reviewNote: '内部初稿，未经医疗机构审核，不替代专业培训与救治',
    updatedAt: '2026-12'
  },
  {
    id: 'cut',
    name: '割伤 / 出血',
    aliases: ['划伤', '外伤出血', '切割伤'],
    category: '家庭与校园',
    sub: '刀具、玻璃、金属锐器',
    level: 'clinic',
    emergencyIf: '出血呈喷射状、快速浸透纱布，或伤口深、边缘裂开、见骨见肌腱。',
    steps: [
      { t: '冲洗', d: '用流动清水冲洗伤口，冲掉泥沙和碎屑，不要用酒精直接冲伤口。' },
      { t: '压迫', d: '用干净纱布或毛巾直接压住伤口，持续 10 分钟不松手，中途不查看。' },
      { t: '包扎', d: '出血减少后用纱布包扎，抬高患肢高于心脏，继续观察是否渗血。' },
      { t: '止血带', d: '四肢大出血、直接压迫无效时，在伤口近心端 5–10 厘米处绑止血带，并记下时间。' },
      { t: '送医', d: '伤口深、污染重、被动物咬伤，尽快就医；必要时 24 小时内接种破伤风。' }
    ],
    dos: ['先用清水冲干净', '持续直接压迫止血', '包扎后抬高患肢'],
    donts: ['撒面粉、香灰、烟丝', '反复掀开纱布看止血没有', '用铁丝、绳子代替止血带'],
    tip: '血液快速浸透纱布时不要换纱布，直接在上面再加一层继续压，同时拨打 120。',
    sourceTitle: '中国红十字会《现场救护》创伤止血技术',
    sourceUrl: 'https://www.redcross.org.cn/',
    reviewer: '',                                  /* 待合作机构指定审核人 */
    reviewStatus: 'draft',                         /* draft=内部初稿 / reviewed=已过医学审核 */
    reviewNote: '内部初稿，未经医疗机构审核，不替代专业培训与救治',
    updatedAt: '2026-12'
  },
  {
    id: 'nosebleed',
    name: '流鼻血',
    aliases: ['鼻衄', '鼻出血'],
    category: '日常意外',
    sub: '干燥、碰撞、抠挖鼻腔',
    level: 'self',
    emergencyIf: '持续按压 20 分钟仍止不住，出血量大伴头晕心慌，或头部外伤后流鼻血。',
    steps: [
      { t: '坐', d: '坐位，身体前倾，头略低，让血从鼻孔流出，不要仰头。' },
      { t: '捏', d: '用拇指和食指捏住鼻翼软骨处（鼻头两侧软的部分），持续按压 10 分钟不松手。' },
      { t: '呼吸', d: '用嘴呼吸，可在鼻梁上冷敷，帮助血管收缩。' },
      { t: '观察', d: '松手后仍出血，再按 10 分钟；20 分钟还止不住就去医院。' }
    ],
    dos: ['身体前倾，让血流出', '捏鼻翼而不是鼻梁', '冷敷鼻梁辅助止血'],
    donts: ['仰头，血会流进咽喉引起呛咳', '往鼻孔塞纸巾、棉花，取出时二次出血', '中途反复松手查看'],
    tip: '头部受过撞击后流鼻血，或流出清水样液体，要警惕颅底损伤，尽快就医。',
    sourceTitle: '中国红十字会《现场救护》鼻出血处理原则',
    sourceUrl: 'https://www.redcross.org.cn/',
    reviewer: '',                                  /* 待合作机构指定审核人 */
    reviewStatus: 'draft',                         /* draft=内部初稿 / reviewed=已过医学审核 */
    reviewNote: '内部初稿，未经医疗机构审核，不替代专业培训与救治',
    updatedAt: '2026-12'
  },
  {
    id: 'bite',
    name: '动物咬伤 / 抓伤',
    aliases: ['狗咬伤', '猫抓伤', '狂犬病暴露', 'animal-bite'],
    category: '动物致伤',
    sub: '犬、猫、鼠等咬伤或抓伤',
    level: 'clinic',
    emergencyIf: '出血不止、伤口深及肌腱或骨骼、咬在头面部或手部，或动物为流浪、疑似狂犬病；数日后出现红肿发热、流脓。',
    steps: [
      { t: '冲洗', d: '立刻用肥皂水和流动清水交替冲洗伤口至少 15 分钟，越早越彻底越好，这是最关键的一步。' },
      { t: '消毒', d: '冲洗后用碘伏或 75% 酒精涂擦伤口内外，不要包扎过紧、不要缝合。' },
      { t: '止血', d: '出血多时用干净纱布直接压迫止血；伤口大时用干净敷料松散覆盖，尽快就医。' },
      { t: '就医', d: '24 小时内到犬伤门诊或急诊：按暴露级别接种狂犬病疫苗，Ⅲ 级暴露还需注射免疫球蛋白，同时评估破伤风。' },
      { t: '观察', d: '能确认主人的动物隔离观察 10 天；流浪动物无法观察时，全程按规范完成疫苗接种。' }
    ],
    dos: ['先冲洗 15 分钟，再想别的', '碘伏消毒后松散覆盖，不缝合', '24 小时内打第一针疫苗'],
    donts: ['用嘴吸伤口、撒香灰草药', '只用创可贴一贴了事', '等“观察几天”再决定打不打疫苗'],
    tip: '狂犬病一旦发病几乎必然死亡，冲洗和首针疫苗都是在跟时间赛跑，不要拖到第二天。',
    sourceTitle: '中国红十字会《现场救护》动物咬伤处理；《狂犬病暴露预防处置工作规范》',
    sourceUrl: 'https://www.chinacdc.cn/',
    reviewer: '',                                  /* 待合作机构指定审核人 */
    reviewStatus: 'draft',                         /* draft=内部初稿 / reviewed=已过医学审核 */
    reviewNote: '内部初稿，未经医疗机构审核，不替代专业培训与救治',
    updatedAt: '2026-12'
  },
  {
    id: 'traffic',
    name: '车祸 / 交通伤',
    aliases: ['交通事故', '车祸伤', 'traffic'],
    category: '交通意外',
    sub: '车辆碰撞、碾压、被撞倒',
    level: 'emergency',
    emergencyIf: '意识不清、呼吸心跳停止、大出血、肢体变形、被卡在车内，或主诉颈部、背部疼痛。',
    steps: [
      { t: '设警', d: '先保自己：开双闪、车后 150 米放三角牌，人员撤到护栏外，不要在车道内站着救人。' },
      { t: '呼救', d: '拨打 120 与 122，报清路段、方向、伤员人数和是否有人被卡；不要先拍视频。' },
      { t: '判断', d: '先看意识和呼吸。无反应无呼吸，立即心肺复苏；有大出血，先压迫止血。' },
      { t: '不搬', d: '怀疑脊柱、颈部、骨盆损伤时保持原位、双手固定头颈，除非起火或有二次撞击风险才整体搬动。' },
      { t: '保暖', d: '覆盖衣物或毯子保暖，不喂水喂药，持续观察呼吸直到急救车到达。' }
    ],
    dos: ['先设警示、先撤到护栏外', '先呼救再施救，说清位置和人数', '怀疑脊柱伤时固定头颈不搬动'],
    donts: ['徒手把伤员从车里拉出来“扶起来坐”', '给伤员喂水、喂止痛药', '在快车道围观停留'],
    tip: '高速或隧道内发生事故，人先撤到护栏外再报警；救人之前先保证自己不会成为第二个伤员。',
    sourceTitle: '中国红十字会《现场救护》创伤救护原则',
    sourceUrl: 'https://www.redcross.org.cn/',
    reviewer: '',                                  /* 待合作机构指定审核人 */
    reviewStatus: 'draft',                         /* draft=内部初稿 / reviewed=已过医学审核 */
    reviewNote: '内部初稿，未经医疗机构审核，不替代专业培训与救治',
    updatedAt: '2026-12'
  },
  {
    id: 'fall',
    name: '儿童跌落',
    aliases: ['摔伤', '高处坠落', '从床上摔下', '坠楼', '跌倒'],
    category: '儿童与居家',
    sub: '从床、沙发、窗台、楼梯跌落',
    level: 'clinic',
    emergencyIf: '头部着地后昏迷、呕吐、抽搐、瞳孔不等大；从高于 1 米或超过身高处跌落；肢体变形、颈背疼痛、腹部持续哭闹。',
    steps: [
      { t: '别急', d: '不要立刻抱起摇晃。先在原地看：有没有反应、呼吸是否正常、有无出血和肢体变形。' },
      { t: '呼救', d: '意识不清、呕吐、抽搐、耳鼻流液或流血，立即拨打 120，同时固定头颈不让其转动。' },
      { t: '处理', d: '出血用干净纱布压迫；肢体变形就地用硬物临时固定，连同上下关节一起固定，不复位。' },
      { t: '观察', d: '即使当场清醒，也要观察 24–48 小时：反复呕吐、嗜睡叫不醒、走路不稳、瞳孔不等大，立刻急诊。' },
      { t: '就医', d: '头部着地、从高处跌落、腹部着地后持续哭闹，建议直接就诊，必要时做影像检查。' }
    ],
    dos: ['先评估再搬动，怀疑颈椎伤固定头颈', '记住跌落高度和着地部位，告诉医生', '24 小时内保持可叫醒的观察'],
    donts: ['立刻抱起摇晃、揉头抹药酒', '哄睡“睡一觉就好了”', '喂水喂饭、给止痛药掩盖症状'],
    tip: '头部外伤后出现“好了一会儿又反复呕吐、越来越蔫”，比当场大哭更危险，直接去急诊。',
    sourceTitle: '中国红十字会《现场救护》创伤救护；儿童意外伤害预防指南',
    sourceUrl: 'https://www.redcross.org.cn/',
    reviewer: '',                                  /* 待合作机构指定审核人 */
    reviewStatus: 'draft',                         /* draft=内部初稿 / reviewed=已过医学审核 */
    reviewNote: '内部初稿，未经医疗机构审核，不替代专业培训与救治',
    updatedAt: '2026-12'
  }

];

/* ------------------------------------------------------------------ 场景表
   只写“这个地点为什么危险 + 预防要点”，处置步骤一律不复制。 */
window.KB.scenes = [
  {
    id: 'kitchen', name: '厨房', env: '家庭',
    image: '../assets/images/scene-kitchen.webp',   /* TODO 迁入现网 8 张插画 */
    intro: '厨房是家里意外密度最高的空间：油温、沸水、刀具和燃气同时存在，而人往往一手拿锅一手接电话。',
    prevent: ['热锅把手朝内、油锅旁常备锅盖', '切菜时手指内扣成爪形', '燃气用完随手关阀']
  },
  {
    id: 'bathroom', name: '浴室', env: '家庭',
    image: '../assets/images/scene-bathroom.webp',
    intro: '洗澡时人体血管扩张、地面湿滑，是晕倒和滑倒的高发地；而插座与吹风机又让触电风险成倍增加。',
    prevent: ['铺防滑垫、装扶手', '浴室插座加防溅盒', '吹风机等电器远离浴缸，用完拔插头']
  },
  {
    id: 'living', name: '客厅', env: '家庭',
    image: '../assets/images/scene-living.webp',
    intro: '客厅看似最安全，却是儿童意外最多的地方：地上拖着电线，茶几上摆着坚果果冻，沙发缝里还塞着硬币。',
    prevent: ['插座装保护盖、电线收进线槽', '3 岁以下不吃整颗坚果和果冻', '吃东西时不追跑打闹']
  },
  {
    id: 'dining', name: '餐厅', env: '家庭 / 食堂',
    image: '../assets/images/scene-dining.webp',
    intro: '吃饭时说话、大笑、赶时间，是噎食最常见的触发条件；而火锅、热汤、刚出锅的油炸食物则带来烫伤风险。',
    prevent: ['细嚼慢咽、吃饭时不追跑说笑', '热汤放过桌内侧', '给老人小孩把食物切小块']
  },
  {
    id: 'pool', name: '泳池', env: '户外 / 场馆',
    image: '../assets/images/scene-pool.webp',
    intro: '真实的溺水多数是安静的：头后仰、口鼻时沉时浮、无法呼救。把孩子交给“会游泳的同伴”看管，是最常见的失误。',
    prevent: ['下水前热身、不空腹不酒后游泳', '儿童全程由成人一臂距离内看护', '遇险先呼救、用竿或圈施救，不盲目下水']
  },
  {
    id: 'playground', name: '操场', env: '校园',
    image: '../assets/images/scene-playground.webp',
    intro: '体育课和课间是扭伤、摔倒最集中的时段，落地姿势不当、场地不平、没热身都会让踝关节瞬间受伤。',
    prevent: ['运动前充分热身、穿合脚运动鞋', '检查场地有无坑洼和杂物', '摔倒时尽量团身、避免手肘直撑']
  },
  {
    id: 'outdoor', name: '户外高温', env: '户外',
    image: '../assets/images/scene-outdoor.webp',
    intro: '高温加高湿时汗液难以蒸发，体温调节会突然失效。中暑不是“晒晕”，而是可能迅速恶化的急症。',
    prevent: ['少量多次补水、避开 11:00–15:00 暴晒', '穿浅色透气衣物', '出现头晕、恶心立即到阴凉处降温']
  },
  {
    id: 'commute', name: '通勤路上', env: '交通',
    image: '../assets/images/scene-commute.webp',
    intro: '骑车急刹、雨天打滑、拥挤时被行李磕碰，都是上学路上常见的受伤原因，伤后最先要判断的是“出血压得住吗”。',
    prevent: ['雨天减速、不撑伞骑单车', '背包带、鞋带系紧', '车内站稳扶好，不急停时不抢门']
  }
];

/* ------------------------------------------------------------------ 媒体表
   视频是详情页的附件，不是独立入口；无视频的条目不建空页，只在详情页显示占位。
   TODO 线上文件名仍是 burn/cut/sprain/choke/heat/shock.mp4，重命名后改 src。 */
window.KB.media = [
  { injuryId: 'burn',     type: 'video', src: 'https://hwh180.github.io/anhu-first-aid/media/assets/videos/burn.mp4',   duration: '03:00', title: '烧烫伤现场处理', sub: '冲洗降温 · 覆盖保护 · 及时就医' },
  { injuryId: 'cut',      type: 'video', src: 'https://hwh180.github.io/anhu-first-aid/media/assets/videos/cut.mp4',    duration: '03:17', title: '止血现场处理',   sub: '直接压迫 · 加压包扎 · 判断就医' },
  { injuryId: 'sprain',   type: 'video', src: 'https://hwh180.github.io/anhu-first-aid/media/assets/videos/sprain.mp4', duration: '03:28', title: '踝关节扭伤现场处理', sub: '制动 · 冰敷 · 加压 · 抬高' },
  { injuryId: 'choke',    type: 'video', src: 'https://hwh180.github.io/anhu-first-aid/media/assets/videos/choke.mp4',  duration: '04:10', title: '气道异物梗阻现场处理', sub: '海姆立克 · 婴儿拍背 · 无意识处理' },
  { injuryId: 'heat',     type: 'video', src: 'https://hwh180.github.io/anhu-first-aid/media/assets/videos/heat.mp4',   duration: '04:01', title: '中暑现场处理',   sub: '转移阴凉 · 快速降温 · 补充液体' },
  { injuryId: 'electric', type: 'video', src: 'https://hwh180.github.io/anhu-first-aid/media/assets/videos/shock.mp4',  duration: '03:03', title: '触电现场处理',   sub: '先断电 · 再施救 · 心肺复苏' },
  { injuryId: 'bite',     type: 'video', src: null, duration: null, title: null, sub: null },  /* 待补 */
  { injuryId: 'traffic',  type: 'video', src: null, duration: null, title: null, sub: null },  /* 待补 */
  { injuryId: 'fall',     type: 'video', src: null, duration: null, title: null, sub: null },  /* 待补 */
  { injuryId: 'drown',    type: 'video', src: null, duration: null, title: null, sub: null },  /* 待补 */
  { injuryId: 'nosebleed',type: 'video', src: null, duration: null, title: null, sub: null }   /* 待补 */
];

/* ------------------------------------------------------------ 场景↔伤情关系
   weight 1 = 该场景的典型伤情，2 = 次要（详情页「相关场景」按此排序） */
window.KB.links = [
  { sceneId: 'kitchen',    injuryId: 'burn',      weight: 1 },
  { sceneId: 'kitchen',    injuryId: 'cut',       weight: 2 },
  { sceneId: 'bathroom',   injuryId: 'sprain',    weight: 1 },
  { sceneId: 'bathroom',   injuryId: 'electric',  weight: 2 },
  { sceneId: 'living',     injuryId: 'electric',  weight: 1 },
  { sceneId: 'living',     injuryId: 'choke',     weight: 2 },
  { sceneId: 'dining',     injuryId: 'choke',     weight: 1 },
  { sceneId: 'dining',     injuryId: 'burn',      weight: 2 },
  { sceneId: 'pool',       injuryId: 'drown',     weight: 1 },
  { sceneId: 'pool',       injuryId: 'sprain',    weight: 2 },
  { sceneId: 'playground', injuryId: 'sprain',    weight: 1 },
  { sceneId: 'playground', injuryId: 'nosebleed', weight: 2 },
  { sceneId: 'outdoor',    injuryId: 'heat',      weight: 1 },
  { sceneId: 'outdoor',    injuryId: 'nosebleed', weight: 2 },
  { sceneId: 'commute',    injuryId: 'cut',       weight: 1 },
  { sceneId: 'commute',    injuryId: 'sprain',    weight: 2 },
  { sceneId: 'outdoor',    injuryId: 'bite',      weight: 1 },
  { sceneId: 'playground', injuryId: 'bite',      weight: 2 },
  { sceneId: 'commute',    injuryId: 'traffic',   weight: 1 },
  { sceneId: 'living',     injuryId: 'fall',      weight: 1 },
  { sceneId: 'playground', injuryId: 'fall',      weight: 2 }
];

/* ------------------------------------------------------------ 展示层常量 */
window.KB.LEVELS = {
  self:      { text: '可自理',   order: 1 },
  clinic:    { text: '需就医',   order: 2 },
  emergency: { text: '立即 120', order: 3 }
};

/* ------------------------------------------------------------ 只读查询接口
   页面与详情页都只通过这里取数，避免各自实现一套过滤导致口径分叉。 */
window.KB.query = (function () {
  var injuries = window.KB.injuries, scenes = window.KB.scenes,
      media = window.KB.media, links = window.KB.links;

  var byId = {};
  injuries.forEach(function (i) { byId[i.id] = i; });

  var mediaBy = {};
  media.forEach(function (m) { mediaBy[m.injuryId] = m; });

  function scenesOf(injuryId) {
    return links.filter(function (l) { return l.injuryId === injuryId; })
      .sort(function (a, b) { return a.weight - b.weight; })
      .map(function (l) {
        var s = scenes.filter(function (x) { return x.id === l.sceneId; })[0];
        return s ? { id: s.id, name: s.name, weight: l.weight } : null;
      })
      .filter(Boolean);
  }

  function injuriesOf(sceneId) {
    return links.filter(function (l) { return l.sceneId === sceneId; })
      .sort(function (a, b) { return a.weight - b.weight; })
      .map(function (l) { return byId[l.injuryId]; })
      .filter(Boolean);
  }

  function match(injury, q) {
    if (!q) return true;
    var hay = [injury.name, injury.category, injury.sub]
      .concat(injury.aliases || [])
      .concat(scenesOf(injury.id).map(function (s) { return s.name; }))
      .join(' ').toLowerCase();
    return hay.indexOf(q.toLowerCase()) > -1;
  }

  return {
    injury: function (id) { return byId[id] || null; },
    media: function (injuryId) { return mediaBy[injuryId] || null; },
    hasVideo: function (injuryId) { var m = mediaBy[injuryId]; return !!(m && m.src); },
    scenesOf: scenesOf,
    injuriesOf: injuriesOf,
    /** 按伤情视图：默认高危在前，同级按名称拼音序由页面决定 */
    listInjuries: function (q) {
      return injuries.filter(function (i) { return match(i, q); })
        .slice()
        .sort(function (a, b) { return window.KB.LEVELS[b.level].order - window.KB.LEVELS[a.level].order; });
    },
    /** 按场景视图：支持搜索命中伤情时高亮该场景 */
    listScenes: function (q) {
      return scenes.map(function (s) {
        var hits = injuriesOf(s.id);
        var sceneMatch = !q || (s.name + s.intro + s.env).toLowerCase().indexOf(q.toLowerCase()) > -1;
        return {
          scene: s,
          injuries: hits,
          hit: hits.filter(function (i) { return match(i, q); }),
          matched: sceneMatch || hits.some(function (i) { return match(i, q); })
        };
      }).filter(function (row) { return row.matched || !q; });
    }
  };
})();
