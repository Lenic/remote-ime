// “按一遍”照着打的句子（docs/architecture.md 4.10）：按双拼方案从下面挑十几句，让每个字母键都按得到几次。
// 方案照服务端的读法来，自己写的布局也行。build.mjs 打成 App/Local/practice.js，App 在 JavaScriptCore 里跑。

import type { Scheme } from '../../../server/src/engine/scheme.ts';

import { schemeOf } from '../../../server/src/net/config.ts';

import { phoneConfig } from './config.ts';

/** 每句和它的拼音，ü 写成 v。都是平常的话，打起来才像平常的手。 */
export const SENTENCES: readonly (readonly [text: string, pinyin: string])[] = [
  ['今天晚上吃什么', 'jin tian wan shang chi shen me'],
  ['我快到家了', 'wo kuai dao jia le'],
  ['你先睡不用等我', 'ni xian shui bu yong deng wo'],
  ['明天早上九点开会', 'ming tian zao shang jiu dian kai hui'],
  ['路上有点堵车', 'lu shang you dian du che'],
  ['帮我拿一下快递', 'bang wo na yi xia kuai di'],
  ['这家面馆很好吃', 'zhe jia mian guan hen hao chi'],
  ['周末一起去爬山吧', 'zhou mo yi qi qu pa shan ba'],
  ['外面下雨记得带伞', 'wai mian xia yu ji de dai san'],
  ['他怎么还没来', 'ta zen me hai mei lai'],
  ['我觉得这个更便宜', 'wo jue de zhe ge geng pian yi'],
  ['照片发给你了', 'zhao pian fa gei ni le'],
  ['下班顺便买点水果', 'xia ban shun bian mai dian shui guo'],
  ['女儿在学画画', 'nv er zai xue hua hua'],
  ['票已经订好了', 'piao yi jing ding hao le'],
  ['风太大把窗关上', 'feng tai da ba chuang guan shang'],
  ['朋友送我两本书', 'peng you song wo liang ben shu'],
  ['苹果和葡萄都要', 'ping guo he pu tao dou yao'],
  ['最近工作特别忙', 'zui jin gong zuo te bie mang'],
  ['空调修好了没有', 'kong tiao xiu hao le mei you'],
  ['别忘了给花浇水', 'bie wang le gei hua jiao shui'],
  ['请问地铁站怎么走', 'qing wen di tie zhan zen me zou'],
  ['我的手机快没电了', 'wo de shou ji kuai mei dian le'],
  ['那边的风景真漂亮', 'na bian de feng jing zhen piao liang'],
  ['冰箱里还有牛奶', 'bing xiang li hai you niu nai'],
  ['孩子已经睡着了', 'hai zi yi jing shui zhao le'],
  ['您慢慢说不着急', 'nin man man shuo bu zhao ji'],
  ['群里的消息你看了吗', 'qun li de xiao xi ni kan le ma'],
  ['裙子洗完晾在外面', 'qun zi xi wan liang zai wai mian'],
  ['这双鞋穿着很舒服', 'zhe shuang xie chuan zhe hen shu fu'],
  ['旅行的钱存够了', 'lv xing de qian cun gou le'],
  ['熊猫在树上睡觉', 'xiong mao zai shu shang shui jiao'],
  ['穷忙了一整天', 'qiong mang le yi zheng tian'],
  ['我俩都喜欢喝热茶', 'wo lia dou xi huan he re cha'],
  ['草莓蛋糕分你一半', 'cao mei dan gao fen ni yi ban'],
  ['钥匙放在桌子上', 'yao shi fang zai zhuo zi shang'],
  ['让我再想一想', 'rang wo zai xiang yi xiang'],
  ['奶奶包的饺子最香', 'nai nai bao de jiao zi zui xiang'],
  ['嗓子疼多喝热水', 'sang zi teng duo he re shui'],
  ['软件更新完要重启', 'ruan jian geng xin wan yao chong qi'],
  ['球赛几点开始', 'qiu sai ji dian kai shi'],
  ['她说话声音很轻', 'ta shuo hua sheng yin hen qing'],
  ['文件存在哪里了', 'wen jian cun zai na li le'],
  ['飞机晚点半小时', 'fei ji wan dian ban xiao shi'],
  ['春天的风很暖和', 'chun tian de feng hen nuan huo'],
  ['附近有没有药店', 'fu jin you mei you yao dian'],
  ['面包刚出炉还很软', 'mian bao gang chu lu hai hen ruan'],
  ['我去楼下扔垃圾', 'wo qu lou xia reng la ji'],
  ['欧洲的冬天冷吗', 'ou zhou de dong tian leng ma'],
  ['爱吃辣的坐这边', 'ai chi la de zuo zhe bian'],
  ['安静一点孩子在睡', 'an jing yi dian hai zi zai shui'],
  ['而且二楼更安静', 'er qie er lou geng an jing'],
  ['恩爱的老两口', 'en ai de lao liang kou'],
  ['跑步跑得腿好酸', 'pao bu pao de tui hao suan'],
  ['批评几句就算了', 'pi ping ji ju jiu suan le'],
  ['盘子碰坏了别怕', 'pan zi peng huai le bie pa'],
  ['这事怪我太粗心', 'zhe shi guai wo tai cu xin'],
  ['坐船去岛上玩', 'zuo chuan qu dao shang wan'],
  ['黄瓜切片拌一拌', 'huang gua qie pian ban yi ban'],
  ['谁把我的伞拿走了', 'shei ba wo de san na zou le'],
  ['能不能再便宜一点', 'neng bu neng zai pian yi yi dian'],
  ['新买的耳机丢了', 'xin mai de er ji diu le'],
  ['全家人一起拍照', 'quan jia ren yi qi pai zhao'],
  ['月亮又大又圆', 'yue liang you da you yuan'],
  ['存款只剩一点点', 'cun kuan zhi sheng yi dian dian'],
  ['贵的不一定好用', 'gui de bu yi ding hao yong'],
  ['嘴上说行心里不愿意', 'zui shang shuo xing xin li bu yuan yi'],
  ['算了还是坐公交吧', 'suan le hai shi zuo gong jiao ba'],
];

/** 每个键要按这么多次；句子最多这么多 */
const ENOUGH = 5;
const MAX_SENTENCES = 14;

export interface Practice {
  /** 方案叫什么，写在空格上 */
  scheme: string;
  semicolon: boolean;
  /** 每句的字和要按的键，一个字两个 */
  sentences: { text: string; keys: string }[];
}

/** 一次加一句：挑最能补上缺的键的那句，按平均每个键补多少比，不然总是挑长的。 */
export function practice(scheme: Scheme): Practice {
  const left = SENTENCES.flatMap(([text, pinyin]) => {
    const codes = pinyin.split(' ').map((s) => scheme.encode(s));
    return codes.every((c) => c !== null) ? [{ text, keys: codes.join('') }] : []; // 自己写的布局可能有打不出来的
  });
  const counts = new Map<string, number>();
  for (const k of left.flatMap((s) => [...s.keys])) counts.set(k, 0);
  /** 缺得越多的键越值钱：常用的键怎么挑都够，先顾不常用的 */
  const worth = (keys: string) => {
    const now = new Map(counts);
    let sum = 0;
    for (const k of keys) {
      const n = now.get(k)!;
      if (n < ENOUGH) sum += (ENOUGH - n) ** 2;
      now.set(k, n + 1);
    }
    return sum / keys.length;
  };
  const sentences: Practice['sentences'] = [];
  while (sentences.length < MAX_SENTENCES && left.length) {
    const best = left.reduce((a, b) => (worth(b.keys) > worth(a.keys) ? b : a));
    if (worth(best.keys) === 0) break;
    left.splice(left.indexOf(best), 1);
    for (const k of best.keys) counts.set(k, counts.get(k)! + 1);
    sentences.push(best);
  }
  return { scheme: scheme.name, semicolon: scheme.usesSemicolon, sentences };
}

/** App 叫的是这个：电脑的配置、手机上选的方案进去（见 phoneConfig），句子出来，是 JSON 文字。 */
(globalThis as Record<string, unknown>).practice = (computer: string, scheme: string): string =>
  JSON.stringify(practice(schemeOf(phoneConfig(computer, scheme).phone)));
