import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { clips } from '../lib/studyBook'
import { reviewCards, reviewQueue } from '../lib/review'

const cards = computed(() => reviewCards(clips.value, 'mixed'))
export function useReviewQueue() {
  const now = ref(Date.now())
  const queue = computed(() => reviewQueue(cards.value, now.value))
  const counts = computed(() => {
    const mixed = queue.value.pending.length
    const grammar = queue.value.pending.filter(card => card.examples[0].kind === '语法').length
    return { mixed, grammar, words: mixed - grammar }
  })
  let timer: ReturnType<typeof setTimeout>
  const refresh = () => { now.value = Date.now() }
  watch([now, cards], () => {
    clearTimeout(timer)
    const midnight = new Date(now.value).setHours(24, 0, 0, 0)
    timer = setTimeout(refresh, Math.max(1, Math.min(midnight, queue.value.next) - Date.now()))
  }, { immediate: true })
  onMounted(() => window.addEventListener('focus', refresh))
  onBeforeUnmount(() => {
    clearTimeout(timer)
    window.removeEventListener('focus', refresh)
  })
  return { queue, cards, counts, now, refresh }
}
