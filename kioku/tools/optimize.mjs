// Kioku: 回答記録から FSRS-6 の設定値（21個）を計算する
// 入力: 1行1カード「rating:day,rating:day,...」（dayは朝4時区切りの日付番号、時刻順）
import fs from 'node:fs';
import { computeParameters, FSRSBindingItem, FSRSBindingReview } from '@open-spaced-repetition/binding';
const MIN_LONG_TERM = Number(process.env.MIN_LONG_TERM || 400);   // 数日あいた復習がこれ未満なら最適化しない
const lines = fs.readFileSync(process.argv[2], 'utf8').trim().split('\n').filter(Boolean);
const items = []; let longTerm = 0, total = 0;
for (const line of lines){
  const revs = line.split(',').map(x => { const [r,d] = x.split(':').map(Number); return { r, d }; });
  const seq = revs.map((v,i) => new FSRSBindingReview(v.r, i===0 ? 0 : Math.max(0, v.d - revs[i-1].d)));
  total += seq.length;
  for (let i=1;i<seq.length;i++){ if (seq[i].deltaT >= 1) longTerm++; }
  for (let i=1;i<seq.length;i++) items.push(new FSRSBindingItem(seq.slice(0, i+1)));
}
const out = { cards: lines.length, reviews: total, longTerm, min: MIN_LONG_TERM };
if (longTerm < MIN_LONG_TERM){ out.status = 'insufficient'; console.log(JSON.stringify(out)); process.exit(0); }
const t0 = Date.now();
const w = await computeParameters(items, { modelVersion: 'FSRS-6', enableShortTerm: true });
out.status = 'ok'; out.params = w.map(x => Math.round(x*10000)/10000); out.sec = (Date.now()-t0)/1000;
console.log(JSON.stringify(out));
