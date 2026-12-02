# HomeFlow Trip v1 · 旅行导入格式

把以下要求交给 ChatGPT：
> 请制定旅行计划，并输出 HomeFlow Trip v1 JSON（参考 schemas/homeflow-trip-v1.schema.json 和 examples/hokkaido-trip-v1.json）。包含每日行程、时间、地点、交通和住宿、待办、行李、预算。未核实的时间价格使用 verification.status='unverified'。保留 importSourceId 与所有 externalId，以便今后更新并保留完成状态。

导入路径：HomeFlow → 计划 → 旅行计划 → 粘贴 JSON → 预览 → 选择已有旅行或创建新旅行 → 确认。

重要：JSON 格式校验由 Worker 的 validatedTripPayload 进行；该 schema 提供基本结构约束，Worker 额外验证日期、重复条目和枚举。未预订的活动必须保持 not_booked。

## 旅行管理中心 · 结构化字段（兼容 v1）

- `trip.budget.amount` 是全程上限，`estimatedAmount` 是预计合计；`categories` 是各类预计金额（含已确认的预订价格），每项包含 `label`、`amount`、`status: estimate|confirmed`，可加 `optional: true`。合计应与预计金额一致。超预算应如实显示，不要篡改预算上限。
- `budget.dailyMeals` 为每日餐饮分配（`date`、`amount`），属于餐饮总预算的细分，不能重复累计；`budget.note` 保存全程备注。不要把预算说明写入 `days[].items`。
- `days[].items` 只保存真实行程；未核实的班次、价格不标为已确认。交通／住宿预订进入 `bookings`，未订票为 `not_booked`，待核实为 `pending`。
- `tasks` 用于旅行前、期间和结束后的准备事项，每项有稳定 externalId、dueDate、assignee 和 visibility；现有提醒机制按日期触发。行李用 `packingLists` 分组，个人分组用参与人的外部别名（只有与已认证参与人 ID 匹配时才显示成员名称），共用分组用 `owner: "shared"`。家庭共享请明确 visibility 为 household；私人清单保持 private。
- 所有外部 ID 必须稳定且全局唯一；已有旅行更新时保留 importSourceId 和已存在的 externalId，避免丢失勾选状态。真实支出在家計簿关联，不把预估金额当实际账目。
