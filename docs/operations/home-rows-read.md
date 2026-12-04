# 首页 D1 rows read：现状与去子查询方案

首页 `loadPublicHome`（`app/modules/forum/home/service.ts`）每行帖子执行两个相关子查询：
回复数 `COUNT(*)` 和最后活跃时间 `MAX(published_at)`。首页最多 50 行，因此一次请求最多
100 次子查询，成本随「被展示主题的回复总数」增长，而不是随页面大小增长。

`threads` 表已经有 `post_count` 与 `last_activity_at` 两列，但它们的维护是脏的，不能直接
喂给首页。本文件记录：旧列的实际维护情况、实测 rows read 对比、以及后续用新列替换的
落地结果。

## 0. 结论（已落地）

PR I1 新增并维护 `threads.public_reply_count` / `threads.public_last_activity_at`，PR I2
把首页查询切到这两列。同一份 300 主题 × 20 回复 + 5 个空主题 + 3 个脏数据主题的数据集上：

| 排序      | 旧查询 rows read | 新查询 rows read |  倍数 |
| --------- | ---------------: | ---------------: | ----: |
| latest    |             7041 |             2166 | 3.25× |
| active    |             9098 |             2166 | 4.20× |
| unreplied |              979 |              348 | 2.81× |

三个排序的 308 / 308 / 5 行结果（replyCount、activityAt、顺序）与旧查询完全一致。
维护与对账测试见 `tests/unit/thread-public-stats.test.ts`，首页等价性测试见
`tests/unit/forum-home-parity.test.ts`。

## 1. 旧列是否存在

`drizzle/0000_burly_la_nuit.sql` 的 `threads` 表已包含：

- `post_count integer NOT NULL DEFAULT 0`
- `last_activity_at text NOT NULL`
- 索引 `threads_board_activity_index (board_id, is_pinned, last_activity_at)`

## 2. 维护路径审计

| 写入路径                   | 位置                                           | `post_count`   | `last_activity_at` |
| -------------------------- | ---------------------------------------------- | -------------- | ------------------ |
| 建主题                     | `app/modules/forum/threads/service.ts:115,147` | 置 1（含首帖） | 置当前时间         |
| 本地发回复                 | `app/modules/forum/posts/service.ts:210`       | +1             | 置当前时间         |
| 本地删回复                 | `app/modules/forum/posts/lifecycle.ts:176`     | -1（下限 0）   | **不更新**         |
| 管理端软删单帖             | `app/modules/forum/posts/lifecycle.ts:187-200` | **不更新**     | **不更新**         |
| 远程回复入库               | `app/modules/federation/remote-note.ts:185`    | +1             | 仅在更新时取较新值 |
| 远程回复删除               | `app/modules/federation/remote-note.ts:234`    | -1（下限 0）   | **不更新**         |
| 屏蔽远程作者（隐藏其帖子） | `app/modules/moderation/actor-block.ts:45`     | **不更新**     | **不更新**         |

与首页查询语义相比，缺口是：

1. `post_count` 统计所有帖子（含首帖、`visibility = 'private'`、`state = 'hidden'`），
   首页 `replyCount` 只统计 `visibility = 'public' AND state = 'published'` 的非首帖。
2. `last_activity_at` 在发帖时写入、删除/隐藏时不回退。首页 `activityAt` 是
   「公开且已发布帖子的 `MAX(published_at)`」，删掉最新回复后两者会分叉。
3. `softDeletePost`（`posts/lifecycle.ts:187`）完全不动这两个列，目前只被
   `tests/unit/post-lifecycle.test.ts` 使用。

## 3. 实测对比

脚本：`scripts/measure-home-rows-read.mts`。用 miniflare 起一个临时本地 D1，按
`drizzle/*.sql` 全量建库，写入 300 个主题 × 20 条回复（6300 帖），分别执行：

- 现状：`loadPublicHome` 的真实查询（两个相关子查询）；
- 候选：同样 SQL，只把两个子查询替换为
  `MAX(threads.post_count - 1, 0) AS replyCount`、`threads.last_activity_at AS activityAt`。

`rows_read` 取 D1 结果集的 `meta.rows_read`；miniflare 的数值是本地模拟，只用于相对比较。

| 排序      | 现状 rows read | 候选 rows read |  倍数 |
| --------- | -------------: | -------------: | ----: |
| latest    |           7013 |           2131 | 3.29× |
| active    |           9048 |           2131 | 4.25× |
| unreplied |            920 |            920 |    1× |

结论：

- `latest` / `active` 的成本与帖子总数成正比；改用 `threads` 列后只与主题数成正比。
  论坛帖子越多，差距越大（每条回复都计入现状，每条主题只计入候选一次）。
- `unreplied` 的 `NOT EXISTS` 子查询仍然存在，所以本方案对该排序没有收益；要一起
  解决需要 `public_reply_count = 0` 这类可索引列。
- 在「两列维护正确」的数据集上，候选查询与现状查询的 300 行结果（replyCount /
  activityAt / 顺序）完全一致（`equivalenceOnCleanData.orderMatches = true`）。
- 在按真实写路径构造的脏数据上（私密回复、删除最新回复、屏蔽远程帖子），3 个主题
  的值与现状不一致，且首页顺序发生变化（`orderMatches = false`）。因此**不能**直接
  把查询切到这两列——这正是 I1 新增独立 `public_*` 列、而不是复用旧列的原因。

## 4. 落地方式（PR I1 / I2）

1. 给 `threads` 增加 `public_reply_count integer NOT NULL DEFAULT 0` 与
   `public_last_activity_at text`（D1 加列是元数据操作，但需要新 migration 与回填）。
2. 在这些位置同步维护（与现有 batch 语句同一事务）：
   - 建主题 / 首帖：计数 0，活跃时间 = 首帖 `published_at`；
   - 本地公开回复入库：+1，活跃时间 = `published_at`；
   - 公开回复删除：-1，并把 `public_last_activity_at` 重算为
     `SELECT MAX(published_at) FROM posts WHERE thread_id = ? AND visibility = 'public' AND state = 'published'`
     （单主题一次，删除频率远低于首页读取）；
   - 远程回复入库/删除：同上，仅 `visibility = 'public'`；
   - 屏蔽远程作者 / 管理端软删：按同样规则 -1 并重算活跃时间；
   - 回填脚本：一条 `GROUP BY thread_id` 的全表聚合，一次性成本。
3. 首页查询改为读这两列，`unreplied` 改为 `public_reply_count = 0`，删除两个相关
   子查询与 `NOT EXISTS`；cursor 的排序字段语义保持不变。
4. 用本脚本的 clean/dirty 两个数据集回归：clean 必须完全一致，dirty 数据集在补齐
   维护后也必须一致。
