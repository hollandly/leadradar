// 行业预设库：20 个常见行业包，一键启用/停用后参与每日扫描与自动归类
// 每个行业给出首字徽标（不使用 emoji）、名称、包含关键词、默认排除词
const INDUSTRY_PRESETS = [
  { icon: '物', name: '物流运输', include_kw: '货源信息,整车运输,零担,货车租赁,找车,找货,仓储配送,专线', exclude_kw: '招聘司机,加盟代理' },
  { icon: '装', name: '装修建材', include_kw: '厂房装修,办公室装修,店铺装修,旧房翻新,水电改造', exclude_kw: '材料批发,招工' },
  { icon: '企', name: '企业服务', include_kw: '财税代理,代理记账,企业团购,ERP,工商注册', exclude_kw: '免费注册,零元代理' },
  { icon: '制', name: '制造加工', include_kw: 'CNC加工,钣金加工,注塑,二手设备,模具', exclude_kw: '技术培训,招商' },
  { icon: '仓', name: '仓储租赁', include_kw: '仓库出租,仓储托管,厂房出租,冷库租赁,带装卸', exclude_kw: '中介勿扰' },
  { icon: '教', name: '教育培训', include_kw: '日语翻译,企业内训,技能培训,课程合作', exclude_kw: '免费试听,招生代理' },
  { icon: '餐', name: '餐饮服务', include_kw: '餐饮设备,餐厅转让,食材配送,后厨改造', exclude_kw: '加盟,招厨师' },
  { icon: '电', name: '电商零售', include_kw: '店铺代运营,直播带货,快递代发,网店装修', exclude_kw: '刷单,兼职' },
  { icon: '美', name: '美容美发', include_kw: '美容仪器,美发设备,门店装修,美业培训', exclude_kw: '招学徒,加盟' },
  { icon: '医', name: '医疗健康', include_kw: '医疗器械,口腔设备,康复设备,诊所装修', exclude_kw: '药品代理,招商' },
  { icon: '车', name: '汽车服务', include_kw: '汽车维修,汽保设备,洗车设备,二手车,汽车美容', exclude_kw: '招聘,加盟' },
  { icon: '房', name: '房产家居', include_kw: '全屋定制,家具定制,软装设计,旧房翻新', exclude_kw: '中介,加盟' },
  { icon: '摄', name: '婚纱摄影', include_kw: '婚纱摄影,写真拍摄,摄影器材,影楼装修', exclude_kw: '招模特,兼职' },
  { icon: '婴', name: '母婴亲子', include_kw: '母婴用品,月嫂服务,亲子摄影,早教设备', exclude_kw: '加盟,代理' },
  { icon: '宠', name: '宠物服务', include_kw: '宠物寄养,宠物医院,宠物食品,宠物美容', exclude_kw: '招商,加盟' },
  { icon: '游', name: '旅游出行', include_kw: '团建定制,包车服务,研学旅行,民宿装修', exclude_kw: '招导游,加盟' },
  { icon: '法', name: '法律财税', include_kw: '法律顾问,合同审查,税务筹划,审计服务', exclude_kw: '免费咨询' },
  { icon: '软', name: '软件开发', include_kw: '小程序开发,APP开发,网站建设,系统定制,SaaS', exclude_kw: '培训,招生' },
  { icon: '营', name: '广告营销', include_kw: '短视频代运营,品牌设计,广告投放,活动策划', exclude_kw: '刷量,兼职' },
  { icon: '农', name: '农业养殖', include_kw: '大棚建设,养殖设备,饲料采购,农机租赁', exclude_kw: '招商,加盟' },
];

// 快捷行业包：一次启用一组行业
const INDUSTRY_PACKS = [
  { name: '物流全套', icon: '包', industries: ['物流运输', '仓储租赁'] },
  { name: '本地生活', icon: '包', industries: ['餐饮服务', '美容美发', '宠物服务', '婚纱摄影'] },
  { name: 'B2B 制造', icon: '包', industries: ['制造加工', '物流运输', '仓储租赁'] },
  { name: '企业服务', icon: '包', industries: ['企业服务', '法律财税', '软件开发', '广告营销'] },
];

module.exports = { INDUSTRY_PRESETS, INDUSTRY_PACKS };
