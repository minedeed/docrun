// Default curated RSS feed catalog
// Source: https://github.com/weekend-project-space/top-rss-list + DocRun developer picks

export interface RssPresetItem {
  title: string;
  url: string;
  tag: string;
}

export const RSS_PRESET_TAGS = [
  "全部",
  "科技开发",
  "效率数码",
  "新闻时政",
  "财经商业",
  "人文生活",
  "公众号聚合",
] as const;

export const CURATED_RSS_PRESETS: RssPresetItem[] = [
  {
    "title": "知乎每日精选",
    "url": "https://www.zhihu.com/rss",
    "tag": "人文生活"
  },
  {
    "title": "阮一峰的网络日志",
    "url": "https://www.ruanyifeng.com/blog/atom.xml",
    "tag": "科技开发"
  },
  {
    "title": "阮一峰的网络日志",
    "url": "http://feeds.feedburner.com/ruanyifeng",
    "tag": "科技开发"
  },
  {
    "title": "少数派",
    "url": "https://sspai.com/feed",
    "tag": "科技开发"
  },
  {
    "title": "美团技术团队",
    "url": "https://tech.meituan.com/feed",
    "tag": "科技开发"
  },
  {
    "title": "V2EX",
    "url": "https://v2ex.com/index.xml",
    "tag": "科技开发"
  },
  {
    "title": "酷 壳 – CoolShell",
    "url": "http://coolshell.cn/feed",
    "tag": "科技开发"
  },
  {
    "title": "爱范儿",
    "url": "https://www.ifanr.com/feed",
    "tag": "效率数码"
  },
  {
    "title": "知乎热榜",
    "url": "https://rsshub.app/zhihu/hotlist",
    "tag": "人文生活"
  },
  {
    "title": "《联合早报》-中港台-即时",
    "url": "https://plink.anyfeeder.com/zaobao/realtime/china",
    "tag": "新闻时政"
  },
  {
    "title": "南方周末-新闻",
    "url": "https://rsshub.app/infzm/2",
    "tag": "新闻时政"
  },
  {
    "title": "机核",
    "url": "https://www.gcores.com/rss",
    "tag": "效率数码"
  },
  {
    "title": "编程随想的博客",
    "url": "https://feeds2.feedburner.com/programthink",
    "tag": "科技开发"
  },
  {
    "title": "奇客Solidot–传递最新科技情报",
    "url": "https://www.solidot.org/index.rss",
    "tag": "科技开发"
  },
  {
    "title": "热榜 - 煎蛋",
    "url": "https://rsshub.app/jandan/top",
    "tag": "人文生活"
  },
  {
    "title": "《联合早报》-国际-即时",
    "url": "https://plink.anyfeeder.com/zaobao/realtime/world",
    "tag": "新闻时政"
  },
  {
    "title": "「ONE · 一个」",
    "url": "https://rsshub.app/one",
    "tag": "人文生活"
  },
  {
    "title": "云风的 BLOG",
    "url": "http://blog.codingnow.com/atom.xml",
    "tag": "科技开发"
  },
  {
    "title": "知乎日报",
    "url": "https://rsshub.app/zhihu/daily",
    "tag": "科技开发"
  },
  {
    "title": "小众软件",
    "url": "http://feed.appinn.com/",
    "tag": "效率数码"
  },
  {
    "title": "抽屉新热榜-168小时最热榜",
    "url": "https://rsshub.app/chouti/top/168",
    "tag": "人文生活"
  },
  {
    "title": "极客公园",
    "url": "http://www.geekpark.net/rss",
    "tag": "科技开发"
  },
  {
    "title": "构建我的被动收入",
    "url": "https://www.bmpi.dev/index.xml",
    "tag": "财经商业"
  },
  {
    "title": "左岸读书",
    "url": "http://www.zreading.cn/feed",
    "tag": "人文生活"
  },
  {
    "title": "掘金 前端",
    "url": "https://rsshub.app/juejin/category/frontend",
    "tag": "科技开发"
  },
  {
    "title": "小众软件",
    "url": "https://www.appinn.com/feed/",
    "tag": "效率数码"
  },
  {
    "title": "虎嗅网",
    "url": "https://www.huxiu.com/rss/0.xml",
    "tag": "效率数码"
  },
  {
    "title": "36氪",
    "url": "https://36kr.com/feed",
    "tag": "效率数码"
  },
  {
    "title": "酷安 - 新鲜图文",
    "url": "https://rsshub.app/coolapk/tuwen-xinxian",
    "tag": "人文生活"
  },
  {
    "title": "太隐",
    "url": "https://wangyurui.com/feed.xml",
    "tag": "人文生活"
  },
  {
    "title": "异次元软件世界",
    "url": "http://feed.iplaysoft.com/",
    "tag": "效率数码"
  },
  {
    "title": "DIYGod - 写代码是热爱，写到世界充满爱!",
    "url": "https://diygod.me/atom.xml",
    "tag": "科技开发"
  },
  {
    "title": "Python 工匠",
    "url": "https://www.zlovezl.cn/feeds/latest/",
    "tag": "科技开发"
  },
  {
    "title": "王垠的博客",
    "url": "https://rsshub.app/blogs/wangyin",
    "tag": "人文生活"
  },
  {
    "title": "bboysoul的博客",
    "url": "https://www.bboy.app/atom.xml",
    "tag": "人文生活"
  },
  {
    "title": "程序员的喵",
    "url": "https://catcoding.me/atom.xml",
    "tag": "科技开发"
  },
  {
    "title": "虎嗅",
    "url": "https://rss.huxiu.com/",
    "tag": "效率数码"
  },
  {
    "title": "微博热搜榜",
    "url": "https://rsshub.app/weibo/search/hot",
    "tag": "人文生活"
  },
  {
    "title": "胡涂说",
    "url": "https://hutusi.com/feed.xml",
    "tag": "人文生活"
  },
  {
    "title": "小众软件",
    "url": "https://feeds.appinn.com/appinns/",
    "tag": "效率数码"
  },
  {
    "title": "土木坛子",
    "url": "https://tumutanzi.com/feed",
    "tag": "人文生活"
  },
  {
    "title": "掘金专栏-字节跳动技术团队",
    "url": "https://rsshub.app/juejin/posts/1838039172387262",
    "tag": "科技开发"
  },
  {
    "title": "开源中国-软件更新资讯",
    "url": "https://rsshub.app/oschina/news/project",
    "tag": "科技开发"
  },
  {
    "title": "知乎日报",
    "url": "http://feeds.feedburner.com/zhihu-daily",
    "tag": "科技开发"
  },
  {
    "title": "oldj's blog",
    "url": "https://oldj.net/feed",
    "tag": "人文生活"
  },
  {
    "title": "每日一文",
    "url": "http://node2.feed43.com/mryw.xml",
    "tag": "人文生活"
  },
  {
    "title": "Randy's Blog",
    "url": "https://lutaonan.com/rss.xml",
    "tag": "人文生活"
  },
  {
    "title": "",
    "url": "https://draveness.me/feed.xml",
    "tag": "人文生活"
  },
  {
    "title": "让小产品的独立变现更简单 - ezindie.com",
    "url": "https://www.ezindie.com/feed/rss.xml",
    "tag": "效率数码"
  },
  {
    "title": "晚晴幽草轩",
    "url": "https://www.jeffjade.com/atom.xml",
    "tag": "人文生活"
  },
  {
    "title": "刘未鹏   Mind Hacks",
    "url": "http://mindhacks.cn/feed/",
    "tag": "人文生活"
  },
  {
    "title": "IT之家",
    "url": "https://www.ithome.com/rss/",
    "tag": "效率数码"
  },
  {
    "title": "IT之家-24 小时最热",
    "url": "https://rsshub.app/ithome/ranking/24h",
    "tag": "效率数码"
  },
  {
    "title": "Decohack",
    "url": "https://www.decohack.com/feed",
    "tag": "人文生活"
  },
  {
    "title": "V2EX",
    "url": "http://www.v2ex.com/index.xml",
    "tag": "科技开发"
  },
  {
    "title": "月光博客",
    "url": "http://www.williamlong.info/rss.xml",
    "tag": "人文生活"
  },
  {
    "title": "ZAKER 精读新闻",
    "url": "https://rsshub.app/zaker/focusread",
    "tag": "新闻时政"
  },
  {
    "title": "透明创业实验",
    "url": "https://blog.t9t.io/atom.xml",
    "tag": "人文生活"
  },
  {
    "title": "36氪",
    "url": "https://www.36kr.com/feed",
    "tag": "效率数码"
  },
  {
    "title": "卡瓦邦噶！ » Feed",
    "url": "https://www.kawabangga.com/feed",
    "tag": "人文生活"
  },
  {
    "title": "离别歌",
    "url": "https://www.leavesongs.com/feed/",
    "tag": "人文生活"
  },
  {
    "title": "风雪之隅",
    "url": "http://www.laruence.com/feed",
    "tag": "人文生活"
  },
  {
    "title": "理想生活实验室",
    "url": "https://www.toodaylab.com/feed",
    "tag": "人文生活"
  },
  {
    "title": "木遥的窗子",
    "url": "http://blog.farmostwood.net/feed",
    "tag": "人文生活"
  },
  {
    "title": "Mac玩儿法",
    "url": "http://www.waerfa.com/feed",
    "tag": "效率数码"
  },
  {
    "title": "掘金专栏-飞猪前端团队",
    "url": "https://rsshub.app/juejin/posts/3051900006845944",
    "tag": "科技开发"
  },
  {
    "title": "有赞技术团队",
    "url": "https://tech.youzan.com/rss/",
    "tag": "科技开发"
  },
  {
    "title": "iDaily 每日环球视野",
    "url": "https://plink.anyfeeder.com/idaily/today",
    "tag": "科技开发"
  },
  {
    "title": "资源分享 - Telegram Channel",
    "url": "https://rsshub.app/telegram/channel/res_share",
    "tag": "人文生活"
  },
  {
    "title": "张鑫旭-鑫空间-鑫生活",
    "url": "https://www.zhangxinxu.com/wordpress/feed/",
    "tag": "人文生活"
  },
  {
    "title": "HelloGitHub 月刊",
    "url": "http://hellogithub.com/rss",
    "tag": "科技开发"
  },
  {
    "title": "maxOS",
    "url": "https://maxoxo.me/rss/",
    "tag": "人文生活"
  },
  {
    "title": "游戏研究社",
    "url": "https://www.yystv.cn/rss/feed",
    "tag": "人文生活"
  },
  {
    "title": "技術討論區   草榴社區 - t66y.com",
    "url": "https://rsshub.app/t66y/7",
    "tag": "人文生活"
  },
  {
    "title": "IT 之家 - IT 资讯",
    "url": "https://rsshub.app/ithome/it",
    "tag": "效率数码"
  },
  {
    "title": "轶哥博客",
    "url": "https://www.wyr.me/rss.xml",
    "tag": "人文生活"
  },
  {
    "title": "精选-PMCAFF互联网产品社区",
    "url": "https://rsshub.app/pmcaff/list/2",
    "tag": "效率数码"
  },
  {
    "title": "潮流周刊",
    "url": "https://weekly.tw93.fun/rss.xml",
    "tag": "人文生活"
  },
  {
    "title": "中国日报: 双语新闻",
    "url": "https://plink.anyfeeder.com/chinadaily/dual",
    "tag": "科技开发"
  },
  {
    "title": "影视资源联盟 - Telegram Channel",
    "url": "https://rsshub.app/telegram/channel/yszylm",
    "tag": "人文生活"
  },
  {
    "title": "GeekPlux",
    "url": "https://geekplux.com/feed.xml",
    "tag": "科技开发"
  },
  {
    "title": "CSS-Tricks",
    "url": "https://css-tricks.com/feed/",
    "tag": "人文生活"
  },
  {
    "title": "技术小黑屋",
    "url": "https://droidyue.com/atom.xml",
    "tag": "科技开发"
  },
  {
    "title": "知乎日报",
    "url": "https://plink.anyfeeder.com/zhihu/daily",
    "tag": "科技开发"
  },
  {
    "title": "端传媒 - 最新",
    "url": "https://plink.anyfeeder.com/initium/latest",
    "tag": "新闻时政"
  },
  {
    "title": "",
    "url": "http://plink.anyfeeder.com/weixin/almosthuman2014",
    "tag": "公众号聚合"
  },
  {
    "title": "十点读书",
    "url": "https://plink.anyfeeder.com/weixin/duhaoshu",
    "tag": "公众号聚合"
  },
  {
    "title": "360 核心安全技术博客",
    "url": "https://blogs.360.net/rss.html",
    "tag": "科技开发"
  },
  {
    "title": "Julia Evans",
    "url": "https://jvns.ca/atom.xml",
    "tag": "人文生活"
  },
  {
    "title": "MacTalk-池建强的随想录",
    "url": "http://macshuo.com/?feed=rss2",
    "tag": "效率数码"
  },
  {
    "title": "weekly 标签新帖",
    "url": "https://discuss-cn.bestxtools.com/atom/t/weekly/discussions",
    "tag": "人文生活"
  },
  {
    "title": "开发者头条",
    "url": "https://plink.anyfeeder.com/toutiao.io",
    "tag": "科技开发"
  },
  {
    "title": "罗辑思维",
    "url": "https://plink.anyfeeder.com/weixin/luojisw",
    "tag": "公众号聚合"
  },
  {
    "title": "读库小报",
    "url": "https://plink.anyfeeder.com/weixin/dukuxiaobao",
    "tag": "公众号聚合"
  },
  {
    "title": "《联合早报》-中港台-即时",
    "url": "https://rsshub.app/zaobao/realtime/china",
    "tag": "新闻时政"
  },
  {
    "title": "Xuanwo's Blog",
    "url": "https://xuanwo.io/index.xml",
    "tag": "人文生活"
  },
  {
    "title": "反斗限免",
    "url": "http://free.apprcn.com/feed/",
    "tag": "人文生活"
  },
  {
    "title": "Amicoyuan的高性能计算世界",
    "url": "https://my-rssh-gwb5d33jd-amicoyuan.vercel.app/hexo/fluid/xingyuanjie.top",
    "tag": "人文生活"
  },
  {
    "title": "今日话题 - 雪球",
    "url": "https://plink.anyfeeder.com/xueqiu/hot",
    "tag": "财经商业"
  },
  {
    "title": "湾区日报第1370期 2021/08/09",
    "url": "https://wanqu.co/feed/",
    "tag": "人文生活"
  },
  {
    "title": "扯氮集",
    "url": "http://weiwuhui.com/feed",
    "tag": "人文生活"
  },
  {
    "title": "少数派 -- Matrix",
    "url": "https://plink.anyfeeder.com/ssapi/matrix",
    "tag": "效率数码"
  },
  {
    "title": "iNote",
    "url": "https://inote.xyz/rss",
    "tag": "人文生活"
  },
  {
    "title": "青年文摘",
    "url": "https://plink.anyfeeder.com/weixin/qnwzwx",
    "tag": "公众号聚合"
  },
  {
    "title": "微博热搜榜",
    "url": "https://plink.anyfeeder.com/weibo/search/hot",
    "tag": "人文生活"
  },
  {
    "title": "美国之音",
    "url": "https://plink.anyfeeder.com/voa/chinese",
    "tag": "新闻时政"
  },
  {
    "title": "书单来了",
    "url": "https://plink.anyfeeder.com/weixin/shudanlaile",
    "tag": "科技开发"
  },
  {
    "title": "免费白嫖公益代理/羊毛 - Telegram Channel",
    "url": "https://rsshub.app/telegram/channel/yangmaoshare",
    "tag": "人文生活"
  },
  {
    "title": "Halfrost's Field",
    "url": "http://halfrost.com/rss/",
    "tag": "人文生活"
  },
  {
    "title": "新华社新闻_新华网",
    "url": "https://plink.anyfeeder.com/newscn/whxw",
    "tag": "新闻时政"
  },
  {
    "title": "好奇心日报",
    "url": "http://www.qdaily.com/feed.xml",
    "tag": "科技开发"
  },
  {
    "title": "InfoQ 推荐",
    "url": "https://plink.anyfeeder.com/infoq/recommend",
    "tag": "科技开发"
  },
  {
    "title": "Deepzz's Blog",
    "url": "https://deepzz.com/feed",
    "tag": "人文生活"
  },
  {
    "title": "三联生活周刊",
    "url": "https://plink.anyfeeder.com/weixin/lifeweek",
    "tag": "新闻时政"
  },
  {
    "title": "二丫讲梵",
    "url": "https://wiki.eryajf.net/rss.xml",
    "tag": "人文生活"
  },
  {
    "title": "web.dev",
    "url": "https://web.dev/feed.xml",
    "tag": "人文生活"
  },
  {
    "title": "",
    "url": "http://plink.anyfeeder.com/weixin/The-Intellectual",
    "tag": "公众号聚合"
  },
  {
    "title": "商业 - 财富中文网 - FORTUNEChina.com",
    "url": "https://plink.anyfeeder.com/fortunechina/shangye",
    "tag": "财经商业"
  },
  {
    "title": "真实故事计划",
    "url": "https://plink.anyfeeder.com/weixin/zhenshigushi1",
    "tag": "公众号聚合"
  },
  {
    "title": "BAI YUN",
    "url": "https://baiyun.me/feed",
    "tag": "科技开发"
  },
  {
    "title": "一天一篇经济学人(双语)",
    "url": "https://plink.anyfeeder.com/weixin/Economist_fans",
    "tag": "财经商业"
  },
  {
    "title": "路透中文",
    "url": "https://plink.anyfeeder.com/reuters/cn",
    "tag": "财经商业"
  },
  {
    "title": "MIT 科技评论 - 本周热榜",
    "url": "https://plink.anyfeeder.com/mittrchina/hot",
    "tag": "人文生活"
  },
  {
    "title": "唐巧的博客",
    "url": "http://blog.devtang.com/atom.xml",
    "tag": "人文生活"
  },
  {
    "title": "华尔街日报",
    "url": "https://plink.anyfeeder.com/wsj/cn",
    "tag": "财经商业"
  },
  {
    "title": "Dan Abramov's Overreacted Blog RSS Feed",
    "url": "https://overreacted.io/rss.xml",
    "tag": "人文生活"
  },
  {
    "title": "雷峰网 业界资讯",
    "url": "https://rsshub.app/leiphone/newsflash",
    "tag": "新闻时政"
  },
  {
    "title": "哈佛商业评论",
    "url": "https://plink.anyfeeder.com/weixin/hbrchinese",
    "tag": "财经商业"
  },
  {
    "title": "参考消息",
    "url": "https://plink.anyfeeder.com/weixin/ckxxwx",
    "tag": "公众号聚合"
  },
  {
    "title": "Tony Bai",
    "url": "http://tonybai.com/feed/",
    "tag": "科技开发"
  },
  {
    "title": "法广",
    "url": "https://plink.anyfeeder.com/rfi/cn",
    "tag": "新闻时政"
  },
  {
    "title": "奔跑中的奶酪",
    "url": "https://www.runningcheese.com/feed",
    "tag": "人文生活"
  },
  {
    "title": "少数派",
    "url": "http://sspai.me/feed",
    "tag": "科技开发"
  },
  {
    "title": "elmagnifico",
    "url": "http://elmagnifico.tech/feed.xml",
    "tag": "人文生活"
  },
  {
    "title": "BBC",
    "url": "https://plink.anyfeeder.com/bbc/cn",
    "tag": "新闻时政"
  },
  {
    "title": "财富中文网",
    "url": "https://plink.anyfeeder.com/fortunechina",
    "tag": "财经商业"
  },
  {
    "title": "吴晓波频道",
    "url": "https://plink.anyfeeder.com/weixin/wuxiaobopd",
    "tag": "财经商业"
  },
  {
    "title": "卢昌海的个人主页",
    "url": "https://www.changhai.org/feed.xml",
    "tag": "科技开发"
  },
  {
    "title": "中国日报: 时政",
    "url": "https://plink.anyfeeder.com/chinadaily/china",
    "tag": "科技开发"
  },
  {
    "title": "央视新闻",
    "url": "https://plink.anyfeeder.com/weixin/cctvnewscenter",
    "tag": "新闻时政"
  },
  {
    "title": "MacTalk",
    "url": "https://plink.anyfeeder.com/weixin/sagacity-mac",
    "tag": "效率数码"
  },
  {
    "title": "疯投圈",
    "url": "https://crazy.capital/feed",
    "tag": "人文生活"
  },
  {
    "title": "光明日报",
    "url": "https://plink.anyfeeder.com/guangmingribao",
    "tag": "人文生活"
  },
  {
    "title": "东哥解读电商",
    "url": "https://plink.anyfeeder.com/weixin/dgjdds",
    "tag": "公众号聚合"
  },
  {
    "title": "财富中文网 / 领导力",
    "url": "https://plink.anyfeeder.com/fortunechina/lindgaoli",
    "tag": "财经商业"
  },
  {
    "title": "半月谈",
    "url": "https://plink.anyfeeder.com/weixin/banyuetan-weixin",
    "tag": "公众号聚合"
  },
  {
    "title": "阑夕",
    "url": "https://plink.anyfeeder.com/weixin/techread",
    "tag": "公众号聚合"
  },
  {
    "title": "雷峰网",
    "url": "https://plink.anyfeeder.com/leiphone",
    "tag": "人文生活"
  },
  {
    "title": "人民日报",
    "url": "https://plink.anyfeeder.com/people-daily",
    "tag": "科技开发"
  },
  {
    "title": "有书",
    "url": "https://plink.anyfeeder.com/weixin/youshucc",
    "tag": "公众号聚合"
  },
  {
    "title": "华尔街见闻",
    "url": "https://plink.anyfeeder.com/weixin/wallstreetcn",
    "tag": "财经商业"
  },
  {
    "title": "码农周刊",
    "url": "https://rsshub.app/manong-weekly",
    "tag": "人文生活"
  },
  {
    "title": "糗事百科",
    "url": "https://plink.anyfeeder.com/weixin/qiubai2005",
    "tag": "科技开发"
  },
  {
    "title": "超能网",
    "url": "https://plink.anyfeeder.com/expreview",
    "tag": "人文生活"
  },
  {
    "title": "虎嗅网",
    "url": "https://plink.anyfeeder.com/weixin/huxiu_com",
    "tag": "效率数码"
  },
  {
    "title": "医学界",
    "url": "https://plink.anyfeeder.com/weixin/yixuejiezazhi",
    "tag": "公众号聚合"
  },
  {
    "title": "36氪",
    "url": "https://plink.anyfeeder.com/36kr",
    "tag": "效率数码"
  },
  {
    "title": "Readhub - 热门话题",
    "url": "https://plink.anyfeeder.com/readhub/topic",
    "tag": "新闻时政"
  },
  {
    "title": "新京报 - 好新闻，无止境",
    "url": "https://plink.anyfeeder.com/bjnews",
    "tag": "新闻时政"
  },
  {
    "title": "今日关注 - 网易新闻",
    "url": "https://plink.anyfeeder.com/netease/today",
    "tag": "新闻时政"
  },
  {
    "title": "Engadget 中国",
    "url": "https://cn.engadget.com/rss.xml",
    "tag": "效率数码"
  },
  {
    "title": "JustPod",
    "url": "https://justpodnews.com/rss/",
    "tag": "新闻时政"
  },
  {
    "title": "前端之巅",
    "url": "https://plink.anyfeeder.com/weixin/frontshow",
    "tag": "科技开发"
  },
  {
    "title": "钛媒体：引领未来商业与生活新知",
    "url": "https://plink.anyfeeder.com/tmtpost",
    "tag": "效率数码"
  },
  {
    "title": "果壳网",
    "url": "https://plink.anyfeeder.com/weixin/Guokr42",
    "tag": "公众号聚合"
  },
  {
    "title": "Readhub / 开发者资讯",
    "url": "https://plink.anyfeeder.com/readhub/technews",
    "tag": "科技开发"
  },
  {
    "title": "腾讯新闻：国际",
    "url": "https://plink.anyfeeder.com/qq/news/world",
    "tag": "新闻时政"
  },
  {
    "title": "科技 - 财富中文网 - FORTUNEChina.com",
    "url": "https://plink.anyfeeder.com/fortunechina/keji",
    "tag": "财经商业"
  },
  {
    "title": "洞见",
    "url": "https://plink.anyfeeder.com/weixin/DJ00123987",
    "tag": "公众号聚合"
  },
  {
    "title": "利维坦",
    "url": "https://plink.anyfeeder.com/weixin/liweitan2014",
    "tag": "公众号聚合"
  },
  {
    "title": "第一财经周刊",
    "url": "https://plink.anyfeeder.com/weixin/CBNweekly2008",
    "tag": "财经商业"
  },
  {
    "title": "Readhub / 区块链快讯",
    "url": "https://plink.anyfeeder.com/readhub/blockchain",
    "tag": "科技开发"
  },
  {
    "title": "猫笔刀",
    "url": "https://plink.anyfeeder.com/weixin/maobidao",
    "tag": "公众号聚合"
  },
  {
    "title": "澎湃新闻 - 首页头条",
    "url": "https://plink.anyfeeder.com/thepaper",
    "tag": "新闻时政"
  },
  {
    "title": "小道消息",
    "url": "https://plink.anyfeeder.com/weixin/WebNotes",
    "tag": "公众号聚合"
  },
  {
    "title": "香港凤凰周刊",
    "url": "https://plink.anyfeeder.com/weixin/phoenixweekly",
    "tag": "新闻时政"
  },
  {
    "title": "新浪专栏-创事记",
    "url": "https://plink.anyfeeder.com/sina/csj",
    "tag": "人文生活"
  },
  {
    "title": "爱范儿",
    "url": "https://plink.anyfeeder.com/ifanr",
    "tag": "效率数码"
  },
  {
    "title": "叶檀财经",
    "url": "https://plink.anyfeeder.com/weixin/tancaijing",
    "tag": "科技开发"
  },
  {
    "title": "人民日报",
    "url": "https://plink.anyfeeder.com/weixin/rmrbwx",
    "tag": "新闻时政"
  },
  {
    "title": "CSDN",
    "url": "https://plink.anyfeeder.com/weixin/CSDNnews",
    "tag": "科技开发"
  },
  {
    "title": "喷嚏-70",
    "url": "https://plink.anyfeeder.com/pentitugua",
    "tag": "人文生活"
  },
  {
    "title": "澳大利亚广播公司",
    "url": "https://plink.anyfeeder.com/abc/cn",
    "tag": "人文生活"
  },
  {
    "title": "Phoenix's island",
    "url": "https://blog.phoenixlzx.com/atom.xml",
    "tag": "人文生活"
  },
  {
    "title": "微软研究院AI头条",
    "url": "https://plink.anyfeeder.com/weixin/MSRAsia",
    "tag": "科技开发"
  },
  {
    "title": "长安街知事",
    "url": "https://plink.anyfeeder.com/weixin/capitalnews",
    "tag": "新闻时政"
  },
  {
    "title": "新智元",
    "url": "https://plink.anyfeeder.com/weixin/AI_era",
    "tag": "科技开发"
  },
  {
    "title": "搬砖小组",
    "url": "https://plink.anyfeeder.com/weixin/banzhuanxiaozu",
    "tag": "公众号聚合"
  },
  {
    "title": "Engadget",
    "url": "http://www.engadget.com/rss.xml",
    "tag": "效率数码"
  },
  {
    "title": "阳志平的网志",
    "url": "https://www.yangzhiping.com/feed.xml",
    "tag": "人文生活"
  },
  {
    "title": "稚晖君 的 bilibili 动态",
    "url": "https://rsshub.app/bilibili/user/dynamic/20259914",
    "tag": "人文生活"
  },
  {
    "title": "纽约时报中文网 国际纵览",
    "url": "http://cn.nytimes.com/rss/news.xml",
    "tag": "新闻时政"
  },
  {
    "title": "腾讯新闻：国内",
    "url": "https://plink.anyfeeder.com/qq/news/china",
    "tag": "新闻时政"
  },
  {
    "title": "首页头条--人民网",
    "url": "https://plink.anyfeeder.com/people",
    "tag": "人文生活"
  },
  {
    "title": "keso怎么看",
    "url": "https://plink.anyfeeder.com/weixin/kesoview",
    "tag": "公众号聚合"
  },
  {
    "title": "全栈应用开发:精益实践",
    "url": "https://www.phodal.com/blog/feeds/rss/",
    "tag": "科技开发"
  },
  {
    "title": "饭统戴老板",
    "url": "https://plink.anyfeeder.com/weixin/worldofboss",
    "tag": "公众号聚合"
  },
  {
    "title": "中国日报: 财经",
    "url": "https://plink.anyfeeder.com/chinadaily/caijing",
    "tag": "科技开发"
  },
  {
    "title": "棱镜",
    "url": "https://plink.anyfeeder.com/weixin/lengjing_qqfinance",
    "tag": "公众号聚合"
  },
  {
    "title": "侠客岛",
    "url": "https://plink.anyfeeder.com/weixin/xiake_island",
    "tag": "公众号聚合"
  },
  {
    "title": "人民网-英语新闻",
    "url": "https://plink.anyfeeder.com/people/english",
    "tag": "新闻时政"
  },
  {
    "title": "ImportNew",
    "url": "https://plink.anyfeeder.com/weixin/importnew",
    "tag": "公众号聚合"
  },
  {
    "title": "南方周末-新闻",
    "url": "https://plink.anyfeeder.com/infzm/news",
    "tag": "新闻时政"
  },
  {
    "title": "Tiny Projects",
    "url": "https://tinyprojects.dev/feed.xml",
    "tag": "人文生活"
  },
  {
    "title": "六神磊磊读金庸",
    "url": "https://plink.anyfeeder.com/weixin/dujinyong6",
    "tag": "公众号聚合"
  },
  {
    "title": "纽约时报",
    "url": "https://plink.anyfeeder.com/nytimes/cn",
    "tag": "新闻时政"
  },
  {
    "title": "新经济100人",
    "url": "https://plink.anyfeeder.com/weixin/qiyejiagc",
    "tag": "财经商业"
  },
  {
    "title": "36氪 - 快讯",
    "url": "https://rsshub.app/36kr/newsflashes",
    "tag": "效率数码"
  },
  {
    "title": "财新网",
    "url": "https://plink.anyfeeder.com/weixin/caixinwang",
    "tag": "科技开发"
  },
  {
    "title": "少数派",
    "url": "https://plink.anyfeeder.com/sspai",
    "tag": "科技开发"
  },
  {
    "title": "科学松鼠会",
    "url": "https://plink.anyfeeder.com/weixin/SquirrelClub",
    "tag": "公众号聚合"
  },
  {
    "title": "解放军报",
    "url": "https://plink.anyfeeder.com/jiefangjunbao",
    "tag": "人文生活"
  },
  {
    "title": "喷嚏网-财经风云",
    "url": "https://plink.anyfeeder.com/dapenti/caijing",
    "tag": "科技开发"
  },
  {
    "title": "喷嚏网-铂程斋",
    "url": "https://plink.anyfeeder.com/dapenti/xilei",
    "tag": "人文生活"
  },
  {
    "title": "笨方法学写作",
    "url": "https://www.cnfeat.com/feed.xml",
    "tag": "人文生活"
  },
  {
    "title": "Vista看天下",
    "url": "https://plink.anyfeeder.com/weixin/vistaweek",
    "tag": "新闻时政"
  },
  {
    "title": "Knowyourself",
    "url": "https://plink.anyfeeder.com/weixin/knowyourself2015",
    "tag": "公众号聚合"
  },
  {
    "title": "腾讯科技",
    "url": "https://plink.anyfeeder.com/weixin/qqtech",
    "tag": "公众号聚合"
  },
  {
    "title": "魔宙",
    "url": "https://plink.anyfeeder.com/weixin/mzmojo",
    "tag": "公众号聚合"
  },
  {
    "title": "华尔街日报",
    "url": "https://cn.wsj.com/zh-hans/rss",
    "tag": "财经商业"
  },
  {
    "title": "观止·每日一文",
    "url": "https://plink.anyfeeder.com/meiriyiwen",
    "tag": "人文生活"
  },
  {
    "title": "Josh Comeau's blog",
    "url": "https://www.joshwcomeau.com/rss.xml",
    "tag": "人文生活"
  },
  {
    "title": "脑洞故事板",
    "url": "https://plink.anyfeeder.com/weixin/ndgs233",
    "tag": "公众号聚合"
  },
  {
    "title": "今日话题 - 雪球",
    "url": "https://xueqiu.com/hots/topic/rss",
    "tag": "财经商业"
  },
  {
    "title": "国家人文历史",
    "url": "https://plink.anyfeeder.com/weixin/gjrwls",
    "tag": "公众号聚合"
  },
  {
    "title": "科技美学",
    "url": "https://plink.anyfeeder.com/weixin/kejimx",
    "tag": "公众号聚合"
  },
  {
    "title": "毛有话说",
    "url": "https://plink.anyfeeder.com/weixin/mao-talk",
    "tag": "公众号聚合"
  },
  {
    "title": "环球科学",
    "url": "https://plink.anyfeeder.com/weixin/ScientificAmerican",
    "tag": "新闻时政"
  },
  {
    "title": "BBC 英语教学",
    "url": "https://plink.anyfeeder.com/bbc/learningenglish",
    "tag": "新闻时政"
  },
  {
    "title": "数字尾巴 - 首页",
    "url": "https://plink.anyfeeder.com/dgtle",
    "tag": "效率数码"
  },
  {
    "title": "经济观察网",
    "url": "https://plink.anyfeeder.com/eeo",
    "tag": "财经商业"
  },
  {
    "title": "环球时报",
    "url": "https://plink.anyfeeder.com/weixin/hqsbwx",
    "tag": "新闻时政"
  },
  {
    "title": "端传媒 / 深度",
    "url": "https://plink.anyfeeder.com/initium/feature",
    "tag": "新闻时政"
  },
  {
    "title": "FreeBuf网络安全行业门户",
    "url": "https://plink.anyfeeder.com/freebuf",
    "tag": "科技开发"
  },
  {
    "title": "铁血军事",
    "url": "https://plink.anyfeeder.com/weixin/tiexuejunshi",
    "tag": "公众号聚合"
  },
  {
    "title": "德林社",
    "url": "https://plink.anyfeeder.com/weixin/delinshe",
    "tag": "公众号聚合"
  },
  {
    "title": "软餐 - 新鲜软件资讯",
    "url": "https://plink.anyfeeder.com/ruancan",
    "tag": "人文生活"
  },
  {
    "title": "人民网",
    "url": "https://plink.anyfeeder.com/weixin/people_rmw",
    "tag": "公众号聚合"
  },
  {
    "title": "读小库",
    "url": "https://plink.anyfeeder.com/weixin/duxiaoku666",
    "tag": "公众号聚合"
  },
  {
    "title": "纽约时报双语版",
    "url": "https://plink.anyfeeder.com/nytimes/dual",
    "tag": "新闻时政"
  },
  {
    "title": "Posts on 煎鱼",
    "url": "https://eddycjy.com/posts/index.xml",
    "tag": "人文生活"
  },
  {
    "title": "中国日报: 专栏",
    "url": "https://plink.anyfeeder.com/chinadaily/column",
    "tag": "科技开发"
  },
  {
    "title": "唐书房",
    "url": "https://plink.anyfeeder.com/weixin/clouds70",
    "tag": "公众号聚合"
  },
  {
    "title": "涛叔",
    "url": "https://taoshu.in/feed.xml",
    "tag": "人文生活"
  },
  {
    "title": "地球知识局",
    "url": "https://plink.anyfeeder.com/weixin/diqiuzhishiju",
    "tag": "公众号聚合"
  },
  {
    "title": "人民网-国内新闻",
    "url": "https://plink.anyfeeder.com/people/politics",
    "tag": "新闻时政"
  },
  {
    "title": "头条 - 求是网",
    "url": "https://plink.anyfeeder.com/qstheory",
    "tag": "人文生活"
  },
  {
    "title": "西秦公子",
    "url": "https://www.ixiqin.com/feed/",
    "tag": "人文生活"
  },
  {
    "title": "极客公园",
    "url": "https://plink.anyfeeder.com/geekpark",
    "tag": "科技开发"
  },
  {
    "title": "理想岛",
    "url": "https://plink.anyfeeder.com/weixin/lixiangdao002",
    "tag": "公众号聚合"
  },
  {
    "title": "Linux 中国◆开源社区",
    "url": "https://plink.anyfeeder.com/linux.cn",
    "tag": "科技开发"
  },
  {
    "title": "单读",
    "url": "https://plink.anyfeeder.com/weixin/dandureading",
    "tag": "公众号聚合"
  },
  {
    "title": "理想生活实验室",
    "url": "https://plink.anyfeeder.com/toodaylab",
    "tag": "人文生活"
  },
  {
    "title": "新华网",
    "url": "https://plink.anyfeeder.com/weixin/newsxinhua",
    "tag": "新闻时政"
  },
  {
    "title": "MOOC",
    "url": "https://plink.anyfeeder.com/weixin/mooc",
    "tag": "公众号聚合"
  },
  {
    "title": "SBS 中文",
    "url": "https://plink.anyfeeder.com/sbs/chinese",
    "tag": "人文生活"
  },
  {
    "title": "人人都是产品经理",
    "url": "https://plink.anyfeeder.com/weixin/woshipm",
    "tag": "效率数码"
  },
  {
    "title": "界面",
    "url": "https://plink.anyfeeder.com/weixin/wowjiemian",
    "tag": "财经商业"
  },
  {
    "title": "钛媒体：引领未来商业与生活新知",
    "url": "https://www.tmtpost.com/feed",
    "tag": "效率数码"
  },
  {
    "title": "中国国家地理",
    "url": "https://plink.anyfeeder.com/weixin/dili360",
    "tag": "公众号聚合"
  },
  {
    "title": "Readhub - 每日早报",
    "url": "https://plink.anyfeeder.com/readhub/daily",
    "tag": "科技开发"
  },
  {
    "title": "界面新闻: 商业",
    "url": "https://plink.anyfeeder.com/jiemian/business",
    "tag": "财经商业"
  },
  {
    "title": "小明明s à domicile",
    "url": "https://www.dongwm.com/atom.xml",
    "tag": "人文生活"
  },
  {
    "title": "YouTube英语精选 的 bilibili 动态",
    "url": "https://rsshub.app/bilibili/user/dynamic/483301783",
    "tag": "人文生活"
  },
  {
    "title": "央视财经",
    "url": "https://plink.anyfeeder.com/weixin/cctvyscj",
    "tag": "财经商业"
  },
  {
    "title": "小胡子哥的个人网站",
    "url": "http://www.barretlee.com/rss2.xml",
    "tag": "人文生活"
  },
  {
    "title": "新世相",
    "url": "https://plink.anyfeeder.com/weixin/thefair2",
    "tag": "科技开发"
  },
  {
    "title": "猎云网",
    "url": "https://plink.anyfeeder.com/lieyunwang",
    "tag": "人文生活"
  },
  {
    "title": "新浪体育",
    "url": "https://plink.anyfeeder.com/weixin/sports_sina",
    "tag": "公众号聚合"
  },
  {
    "title": "美股研究社",
    "url": "https://plink.anyfeeder.com/weixin/meigushe",
    "tag": "公众号聚合"
  },
  {
    "title": "小球飞鱼",
    "url": "https://mantyke.icu/index.xml",
    "tag": "人文生活"
  },
  {
    "title": "维基百科优良条目供稿",
    "url": "https://zh.wikipedia.org/w/api.php?action=featuredfeed&feed=good&feedformat=atom",
    "tag": "人文生活"
  },
  {
    "title": "译言",
    "url": "https://plink.anyfeeder.com/weixin/yeeyancom",
    "tag": "公众号聚合"
  },
  {
    "title": "触乐",
    "url": "http://www.chuapp.com/feed",
    "tag": "人文生活"
  },
  {
    "title": "caoz的梦呓",
    "url": "https://plink.anyfeeder.com/weixin/caozsay",
    "tag": "公众号聚合"
  },
  {
    "title": "新财富",
    "url": "https://plink.anyfeeder.com/weixin/newfortune",
    "tag": "财经商业"
  },
  {
    "title": "21世纪经济报道",
    "url": "https://plink.anyfeeder.com/weixin/jjbd21",
    "tag": "财经商业"
  },
  {
    "title": "王登科-DK博客",
    "url": "https://greatdk.com/feed",
    "tag": "人文生活"
  },
  {
    "title": "DBA Notes",
    "url": "http://dbanotes.net/feed",
    "tag": "人文生活"
  },
  {
    "title": "槽边往事",
    "url": "https://plink.anyfeeder.com/weixin/bitsea",
    "tag": "公众号聚合"
  },
  {
    "title": "澎湃新闻",
    "url": "https://plink.anyfeeder.com/weixin/thepapernews",
    "tag": "新闻时政"
  },
  {
    "title": "Anyway.FM 设计杂谈",
    "url": "https://anyway.fm/rss.xml",
    "tag": "效率数码"
  },
  {
    "title": "笔记侠",
    "url": "https://plink.anyfeeder.com/weixin/Notesman",
    "tag": "公众号聚合"
  },
  {
    "title": "物种日历",
    "url": "https://plink.anyfeeder.com/weixin/guokrpac",
    "tag": "公众号聚合"
  },
  {
    "title": "X博士",
    "url": "https://plink.anyfeeder.com/weixin/doctorx666",
    "tag": "公众号聚合"
  },
  {
    "title": "人民网-国际新闻",
    "url": "https://plink.anyfeeder.com/people/world",
    "tag": "新闻时政"
  },
  {
    "title": "经济学人",
    "url": "https://plink.anyfeeder.com/weixin/theeconomist",
    "tag": "财经商业"
  },
  {
    "title": "知乎热榜",
    "url": "https://plink.anyfeeder.com/zhihu/hotlist",
    "tag": "人文生活"
  },
  {
    "title": "张佳玮写字的地方",
    "url": "https://plink.anyfeeder.com/weixin/zhangjiawei_1983",
    "tag": "公众号聚合"
  },
  {
    "title": "南方周末",
    "url": "https://plink.anyfeeder.com/weixin/nanfangzhoumo",
    "tag": "新闻时政"
  },
  {
    "title": "三节课",
    "url": "https://plink.anyfeeder.com/weixin/sanjieke01",
    "tag": "公众号聚合"
  },
  {
    "title": "أخبار - آخر أخبار اليوم   الجزيرة نت",
    "url": "https://plink.anyfeeder.com/aljazeera/news",
    "tag": "新闻时政"
  },
  {
    "title": "虎嗅",
    "url": "https://plink.anyfeeder.com/huxiu",
    "tag": "效率数码"
  },
  {
    "title": "界面新闻: 新闻",
    "url": "https://plink.anyfeeder.com/jiemian/news",
    "tag": "财经商业"
  },
  {
    "title": "阿里云盘发布频道 - Telegram Channel",
    "url": "http://rsshub.app/telegram/channel/shareAliyun",
    "tag": "人文生活"
  },
  {
    "title": "人人都是产品经理",
    "url": "https://www.woshipm.com/feed",
    "tag": "效率数码"
  },
  {
    "title": "中国日报: 资讯",
    "url": "https://plink.anyfeeder.com/chinadaily/world",
    "tag": "科技开发"
  },
  {
    "title": "简书首页",
    "url": "https://plink.anyfeeder.com/jianshu/home",
    "tag": "人文生活"
  },
  {
    "title": "cnBeta",
    "url": "https://plink.anyfeeder.com/cnbeta",
    "tag": "人文生活"
  },
  {
    "title": "经济日报",
    "url": "https://plink.anyfeeder.com/jingjiribao",
    "tag": "财经商业"
  },
  {
    "title": "热门文章 - 日榜 - 人人都是产品经理",
    "url": "https://plink.anyfeeder.com/woshipm/popular",
    "tag": "效率数码"
  },
  {
    "title": "Bing每日壁纸",
    "url": "https://rsshub.app/bing",
    "tag": "人文生活"
  },
  {
    "title": "V2EX - 技术",
    "url": "https://www.v2ex.com/feed/tab/tech.xml",
    "tag": "科技开发"
  },
  {
    "title": "果壳网 科学人",
    "url": "https://plink.anyfeeder.com/guokr/scientific",
    "tag": "人文生活"
  },
  {
    "title": "新京报书评周刊",
    "url": "https://plink.anyfeeder.com/weixin/ibookreview",
    "tag": "新闻时政"
  },
  {
    "title": "机核",
    "url": "https://plink.anyfeeder.com/gcores",
    "tag": "效率数码"
  },
  {
    "title": "LinkedIn 领英",
    "url": "https://plink.anyfeeder.com/weixin/LinkedIn-China",
    "tag": "公众号聚合"
  },
  {
    "title": "豆瓣最受欢迎的书评",
    "url": "https://www.douban.com/feed/review/book",
    "tag": "人文生活"
  },
  {
    "title": "虹膜",
    "url": "https://plink.anyfeeder.com/weixin/IrisMagazine",
    "tag": "公众号聚合"
  },
  {
    "title": "贼拉正经的技术博客",
    "url": "https://stackoverflow.wiki/blog/rss.xml",
    "tag": "科技开发"
  },
  {
    "title": "雪球",
    "url": "https://plink.anyfeeder.com/weixin/xueqiujinghua",
    "tag": "财经商业"
  },
  {
    "title": "南方周末-推荐",
    "url": "https://plink.anyfeeder.com/infzm/recommends",
    "tag": "新闻时政"
  },
  {
    "title": "月光博客",
    "url": "http://feed.williamlong.info/",
    "tag": "人文生活"
  },
  {
    "title": "人物",
    "url": "https://plink.anyfeeder.com/weixin/renwumag1980",
    "tag": "新闻时政"
  },
  {
    "title": "连岳",
    "url": "https://plink.anyfeeder.com/weixin/ilianyue",
    "tag": "公众号聚合"
  },
  {
    "title": "Anthony Fu",
    "url": "https://antfu.me/feed.xml",
    "tag": "人文生活"
  },
  {
    "title": "架构师之路",
    "url": "https://plink.anyfeeder.com/weixin/gh_10a6b96351a9",
    "tag": "科技开发"
  },
  {
    "title": "研究 - 财富中文网 - FORTUNEChina.com",
    "url": "https://plink.anyfeeder.com/fortunechina/report",
    "tag": "财经商业"
  },
  {
    "title": "福布斯",
    "url": "https://plink.anyfeeder.com/weixin/forbes_china",
    "tag": "公众号聚合"
  },
  {
    "title": "看理想",
    "url": "https://plink.anyfeeder.com/weixin/ikanlixiang",
    "tag": "公众号聚合"
  },
  {
    "title": "中国企业家杂志",
    "url": "https://plink.anyfeeder.com/weixin/iceo-com-cn",
    "tag": "公众号聚合"
  },
  {
    "title": "抽屉新热榜",
    "url": "https://plink.anyfeeder.com/chouti/hot",
    "tag": "人文生活"
  },
  {
    "title": "只读",
    "url": "https://www.rdonly.com/?feed=rss2",
    "tag": "人文生活"
  },
  {
    "title": "优设-UISDC",
    "url": "http://www.uisdc.com/feed",
    "tag": "效率数码"
  },
  {
    "title": "南都周刊",
    "url": "https://plink.anyfeeder.com/weixin/nbweekly",
    "tag": "新闻时政"
  },
  {
    "title": "简书",
    "url": "https://plink.anyfeeder.com/weixin/jianshuio",
    "tag": "公众号聚合"
  },
  {
    "title": "4K影视屋(分屋）-蓝光无损电影 - Telegram Channel",
    "url": "https://rsshub.app/telegram/channel/dianying4K",
    "tag": "人文生活"
  },
  {
    "title": "刘润",
    "url": "https://plink.anyfeeder.com/weixin/runliu-pub",
    "tag": "财经商业"
  },
  {
    "title": "经济观察报",
    "url": "https://plink.anyfeeder.com/weixin/eeo-com-cn",
    "tag": "财经商业"
  },
  {
    "title": "丁香医生",
    "url": "https://plink.anyfeeder.com/weixin/DingXiangYiSheng",
    "tag": "公众号聚合"
  },
  {
    "title": "品玩",
    "url": "https://plink.anyfeeder.com/pingwest",
    "tag": "效率数码"
  },
  {
    "title": "小众软件",
    "url": "https://plink.anyfeeder.com/appinn",
    "tag": "效率数码"
  },
  {
    "title": "煎蛋",
    "url": "https://plink.anyfeeder.com/jiandan",
    "tag": "人文生活"
  },
  {
    "title": "丁香妈妈",
    "url": "https://plink.anyfeeder.com/weixin/DingXiangMaMi",
    "tag": "公众号聚合"
  },
  {
    "title": "历史研习社",
    "url": "https://plink.anyfeeder.com/weixin/mingqinghistory",
    "tag": "公众号聚合"
  },
  {
    "title": "简书: 热门",
    "url": "https://plink.anyfeeder.com/jianshu/trending/weekly",
    "tag": "人文生活"
  },
  {
    "title": "界面新闻: 财经",
    "url": "https://plink.anyfeeder.com/jiemian/finance",
    "tag": "财经商业"
  },
  {
    "title": "Rust 官方博客",
    "url": "https://blog.rust-lang.org/feed.xml",
    "tag": "科技开发"
  },
  {
    "title": "Hacker News 热门",
    "url": "https://hnrss.org/frontpage",
    "tag": "科技开发"
  }
];
