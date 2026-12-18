# Kioku 復習間隔の最適化（FSRS-6）

ブラウザ（GitHub Pages）では最適化のライブラリが動かないため、Node.js で計算して結果を Supabase に保存する。

## 手順
1. Supabase（Enube web）で、ユーザーごとの回答記録を1行1カードの形で取り出す：
   ```sql
   select string_agg(seq, E'\n') from (
     select string_agg(rating||':'||(((reviewed_at at time zone 'Asia/Tokyo') - interval '4 hours')::date - date '2026-01-01'), ',' order by reviewed_at) seq
     from public.srs_review_logs where user_id = '<USER_ID>' group by card_id) t;
   ```
   結果を `data.txt` に保存する。
2. 計算する：
   ```
   npm i @open-spaced-repetition/binding@0.6.3
   node optimize.mjs data.txt
   ```
   日をまたいだ復習が400回未満なら `"status":"insufficient"` が出て、何もしない。
3. `"status":"ok"` なら、出た21個の値を保存する：
   ```sql
   insert into public.srs_settings (user_id, fsrs_params, use_params, params_meta)
   values ('<USER_ID>', '[...21個...]'::jsonb, true, '{"at":"<日時>","longTerm":<回数>,"reviews":<回数>}'::jsonb)
   on conflict (user_id) do update set fsrs_params = excluded.fsrs_params, use_params = true, params_meta = excluded.params_meta;
   ```
アプリは次の同期でこの値を読み込み、復習の間隔の計算に使う（設定画面でオフにすれば標準に戻る）。
