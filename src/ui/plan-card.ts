/**
 * 方案卡片：可优化空间总卡 + 单项优先级卡。
 *
 * 模型只能点 `total` / `priority`（最多带一个本地 id），卡片上的项目、金额、
 * 比例、执行计划全部从本地 `SpendPlan` 取，模型碰不到数字。
 */

import { t, type MsgKey } from '../i18n/strings'
import { currencyUnit } from '../core/ledger/currency'
import { formatCents } from './format'
import type { PlanBlock, PlanCandidate, SpendPlan } from '../core/insight/plan'

function detailText(candidate: PlanCandidate): string {
  if (candidate.kind === 'subscription') return t('plan.card.recDetail.subscription')
  return t('plan.card.recDetail.merchant', {
    from: candidate.perWeek ?? 0,
    to: candidate.targetPerWeek ?? 3,
  })
}

function reasonLabel(key: PlanCandidate['reasons'][number]): string {
  return t(`plan.reason.${key}` as MsgKey)
}

function renderTotal(host: HTMLElement, plan: SpendPlan): void {
  const cur = currencyUnit()
  const card = host.createDiv({ cls: 'bz-plan-card is-total' })

  const recs = card.createDiv({ cls: 'bz-plan-recs' })
  for (const candidate of plan.candidates) {
    const row = recs.createDiv({ cls: 'bz-plan-rec' })
    row.createSpan({ cls: 'bz-plan-rec-name', text: candidate.name })
    row.createSpan({ cls: 'bz-plan-rec-detail', text: detailText(candidate) })
    row.createSpan({
      cls: 'bz-plan-rec-amount',
      text: `${formatCents(candidate.savingCents)} ${cur}`,
    })
  }

  const total = card.createDiv({ cls: 'bz-plan-total' })
  const top = total.createDiv({ cls: 'bz-plan-total-top' })
  top.createSpan({ cls: 'bz-plan-total-label', text: t('plan.card.totalTitle') })
  top.createSpan({ cls: 'bz-plan-total-value', text: formatCents(plan.totalSavingCents) })
  top.createSpan({ cls: 'bz-plan-total-unit', text: t('plan.card.totalUnit', { cur }) })

  const bar = total.createDiv({ cls: 'bz-plan-bar' })
  plan.candidates.forEach((candidate, index) => {
    const seg = bar.createEl('i', { cls: `is-s${index}` })
    const pct =
      plan.totalSavingCents > 0
        ? Math.round((candidate.savingCents / plan.totalSavingCents) * 100)
        : 0
    seg.setCssProps({ width: `${Math.max(4, pct)}%` })
  })

  total.createDiv({
    cls: 'bz-plan-total-note',
    text: plan.candidates
      .map((candidate) => `${candidate.name} ${formatCents(candidate.savingCents)}`)
      .join(' · '),
  })
  card.createDiv({ cls: 'bz-plan-basis', text: t('plan.card.totalNote') })
}

function renderPriority(host: HTMLElement, plan: SpendPlan, id: string | undefined): void {
  const cur = currencyUnit()
  // 给了 id 就必须命中：模型点错 id 时宁可不画，也不能把别的项目标成「优先级 01」
  let index = 0
  if (id !== undefined) {
    index = plan.candidates.findIndex((item) => item.id === id)
    if (index < 0) return
  }
  const candidate = plan.candidates[index]
  if (candidate === undefined) return

  const card = host.createDiv({ cls: 'bz-plan-card is-priority' })
  card.createDiv({
    cls: 'bz-plan-priority-kicker',
    text: t('plan.card.priorityKicker', { n: String(index + 1).padStart(2, '0') }),
  })
  card.createDiv({ cls: 'bz-plan-priority-name', text: candidate.name })

  const main = card.createDiv({ cls: 'bz-plan-priority-main' })
  const value = main.createDiv({ cls: 'bz-plan-priority-value' })
  value.createEl('b', { text: formatCents(candidate.savingCents) })
  value.createSpan({ text: t('plan.card.totalUnit', { cur }) })

  const pct =
    candidate.currentCents > 0
      ? Math.round((candidate.savingCents / candidate.currentCents) * 100)
      : 0
  const delta = main.createDiv({ cls: 'bz-plan-priority-delta' })
  delta.createSpan({ text: t('plan.card.current') })
  delta.createEl('b', { text: `−${formatCents(candidate.savingCents)}` })
  delta.createSpan({ text: t('plan.card.deltaMeta', { cur, pct }) })

  const reasons = card.createDiv({ cls: 'bz-plan-reasons' })
  for (const reason of candidate.reasons) {
    reasons.createSpan({ text: reasonLabel(reason) })
  }

  const exec = card.createDiv({ cls: 'bz-plan-priority-plan' })
  exec.createEl('b', { text: t('plan.card.execLabel') })
  if (candidate.kind === 'subscription') {
    exec.createSpan({
      text: t('plan.card.execSubscription', {
        name: candidate.name,
        amount: formatCents(candidate.savingCents),
        cur,
      }),
    })
  } else {
    const weeklyBudget = Math.round((candidate.targetPerWeek ?? 3) * (candidate.avgCents ?? 0))
    exec.createSpan({
      text: t('plan.card.execMerchant', {
        from: candidate.perWeek ?? 0,
        to: candidate.targetPerWeek ?? 3,
        budget: formatCents(weeklyBudget),
        cur,
      }),
    })
  }

  const review = card.createDiv({ cls: 'bz-plan-review' })
  review.createSpan({ text: t('plan.card.reviewLabel') })
  review.createEl('b', {
    text:
      candidate.kind === 'subscription'
        ? t('plan.card.reviewSubscription', { name: candidate.name })
        : t('plan.card.reviewMerchant', {
            name: candidate.name,
            n: candidate.targetPerWeek ?? 3,
          }),
  })
  const next = plan.candidates[index + 1]
  review.createSpan({
    text:
      next === undefined
        ? t('plan.card.reviewDone')
        : t('plan.card.reviewNext', { name: next.name }),
  })

}

export function renderPlanBlock(
  host: HTMLElement,
  spec: PlanBlock,
  plan: SpendPlan | null,
): void {
  if (plan === null || plan.candidates.length === 0) return
  if (spec.kind === 'total') renderTotal(host, plan)
  else renderPriority(host, plan, spec.id)
}
