<script setup lang="ts">
import { computed, ref } from 'vue'
import { dayKey, useActivity } from '../composables/useActivity'
import { formatDuration } from '../lib/format'

const { days } = useActivity()
const weekdays = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
const props = defineProps<{ today: Date }>()
const weekCount = 26
const focusDay = ref('')
const hintDay = ref('')

const weeks = computed(() => {
  const now = props.today
  const todayKey = dayKey(now)
  const daysBack = (now.getDay() + 6) % 7 + 7 * (weekCount - 1)
  const firstMonday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysBack)
  return Array.from({ length: weekCount }, (_, week) => Array.from({ length: 7 }, (_, weekday) => {
    const date = new Date(firstMonday)
    date.setDate(firstMonday.getDate() + week * 7 + weekday)
    const key = dayKey(date)
    const seconds = days.value[key]?.watchSec ?? 0
    const future = key > todayKey
    const level = seconds <= 0 ? 0 : seconds < 600 ? 1 : seconds < 1800 ? 2 : seconds < 3600 ? 3 : 4
    const status = seconds > 0 ? '观看 ' + formatDuration(seconds) : '无观看记录'
    return { key, month: date.getMonth() + 1, future, today: key === todayKey,
      level, title: key + ' ' + weekdays[weekday] + ' · ' + status }
  }))
})

const months = computed(() => {
  const labels = weeks.value.map((week, column) => ({ month: week[0].month, column }))
    .filter((label, i, all) => !i || label.month !== all[i - 1].month)
  // 窗口两端可能只有一周属于某个月，留足月份文字所需的列宽。
  return labels.filter((label, i) => (labels[i + 1]?.column ?? weekCount) - label.column >= 3)
})
const activeDays = computed(() => weeks.value.flat().filter(day => !day.future && day.level > 0).length)
const tabDay = computed(() => weeks.value.some(week => week.some(day => day.key === focusDay.value && !day.future))
  ? focusDay.value : dayKey(props.today))

function moveFocus(event: KeyboardEvent, column: number, row: number) {
  if (event.key === 'Escape') { hintDay.value = ''; return }
  switch (event.key) {
    case 'ArrowLeft': column--; break
    case 'ArrowRight': column++; break
    case 'ArrowUp': row--; break
    case 'ArrowDown': row++; break
    default: return
  }
  event.preventDefault()
  const day = weeks.value[column]?.[row]
  if (day && !day.future) {
    const cell = event.currentTarget as HTMLButtonElement
    cell.parentElement?.querySelector<HTMLButtonElement>(`[data-date="${day.key}"]`)?.focus()
  }
}
</script>

<template>
  <div class="study-calendar">
    <p class="calendar-summary">近 {{ weekCount }} 周 · 学习 {{ activeDays }} 天</p>
    <div class="heatmap">
      <div class="plot" role="group" aria-label="每日观看时长" :style="{ '--weeks': weekCount }">
        <span v-for="label in months" :key="label.column" class="month" aria-hidden="true"
          :style="{ gridColumn: (label.column + 2) + ' / span 3' }">{{ label.month }}月</span>
        <span v-for="row in [0, 2, 4]" :key="row" class="weekday" aria-hidden="true"
          :style="{ gridRow: row + 2 }">{{ weekdays[row] }}</span>
        <template v-for="(week, column) in weeks" :key="week[0].key">
          <template v-for="(day, row) in week" :key="day.key">
            <button v-if="!day.future" type="button" class="day" :data-date="day.key" :data-level="day.level"
              :style="{ gridColumn: column + 2, gridRow: row + 2 }" :aria-current="day.today ? 'date' : undefined"
              :aria-label="day.title" :tabindex="tabDay === day.key ? 0 : -1"
              @pointerenter="hintDay = day.key" @pointerleave="hintDay = ''" @click="hintDay = day.key"
              @focus="focusDay = hintDay = day.key" @blur="hintDay = ''" @keydown="moveFocus($event, column, row)">
              <span v-if="hintDay === day.key" class="hint" aria-hidden="true"
                :class="{ start: column < 8, end: column >= weekCount - 8 }">{{ day.title }}</span>
            </button>
          </template>
        </template>
      </div>
      <div class="legend"><span class="today-key" aria-hidden="true"></span>今天
        <span class="scale">少<i v-for="level in 5" :key="level" :data-level="level - 1" aria-hidden="true"></i>多</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.study-calendar { min-width:0; }
.legend,.scale { display:flex; align-items:center; }
.calendar-summary { margin:0 0 1.1em; font-size:clamp(12px,.72vw,18px); color:var(--muted); }
.heatmap { container-type:inline-size; padding:0 1px 0 0; }
.plot {
  display:grid;
  grid-template-columns:clamp(24px,5.3cqw,42px) repeat(var(--weeks), minmax(0, 1fr));
  gap:clamp(2px, .72cqw, 6px);
  align-items:center;
}
.month,.weekday,.legend { font-size:clamp(11px,2.15cqw,17px); color:var(--muted); line-height:1; }
.month { grid-row:1; padding-bottom:4px; white-space:nowrap; }
.weekday { grid-column:1; white-space:nowrap; line-height:0; }
.day,.scale i,.today-key { border-radius:clamp(2px,.5cqw,4px); }
.day { position:relative; width:100%; aspect-ratio:1; min-width:0; padding:0; border:0; cursor:default; }
[data-level="0"],.today-key { background:var(--calendar-empty); }
[data-level="1"] { background:var(--calendar-low); }
[data-level="2"] { background:var(--calendar-medium); }
[data-level="3"] { background:var(--calendar-high); }
[data-level="4"] { background:var(--calendar-peak); }
.day[aria-current="date"],.today-key { box-shadow:0 0 0 1px var(--accent), inset 0 0 0 1px var(--bg); }
.day:hover,.day:focus-visible { z-index:1; outline:1px solid var(--text); outline-offset:0; }
.hint {
  position:absolute; z-index:2; bottom:calc(100% + 6px); left:50%; transform:translateX(-50%);
  padding:6px 8px; border:1px solid var(--border); border-radius:4px; background:var(--popup-bg);
  box-shadow:0 3px 10px #0005; color:var(--text);
  font-size:12px; line-height:1.35; white-space:nowrap; pointer-events:none;
}
.hint.start { left:0; transform:none; }
.hint.end { left:auto; right:0; transform:none; }
.legend { margin-top:1.15em; gap:.45em; }
.today-key,.scale i { display:inline-block; width:.92em; height:.92em; }
.scale { margin-left:auto; gap:.27em; }
</style>
