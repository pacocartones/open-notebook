import { ReactNode } from 'react'
import { act, renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { useGeneratePodcast, usePodcastEpisodes } from './use-podcasts'
import type { PodcastEpisode, PodcastGenerationRequest } from '@/lib/types/podcasts'

const api = vi.hoisted(() => ({
  listEpisodes: vi.fn(),
  getJobStatus: vi.fn(),
  generatePodcast: vi.fn(),
  retryEpisode: vi.fn(),
}))
vi.mock('@/lib/api/podcasts', () => ({ podcastsApi: api }))
vi.mock('@/lib/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }))

const ep = (id: string, s: string) =>
  ({ id, name: 'E', job_status: s }) as unknown as PodcastEpisode
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

let jobs: Record<string, string | Error>
let episodes: PodcastEpisode[]
let listDown: boolean
let next = 0

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: 2, staleTime: 300_000, refetchOnWindowFocus: false } },
  })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  return {
    list: () => renderHook(() => usePodcastEpisodes(), { wrapper }),
    gen: () => renderHook(() => useGeneratePodcast(), { wrapper }),
  }
}

describe('r78 probe', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    jobs = {}
    episodes = []
    listDown = false
    api.listEpisodes.mockImplementation(async () => {
      if (listDown) throw new Error('down')
      return episodes
    })
    api.getJobStatus.mockImplementation(async (id: string) => {
      const s = jobs[id]
      if (s instanceof Error) throw s
      return s ?? 'completed'
    })
    api.generatePodcast.mockImplementation(async () => {
      const id = `command:p${++next}`
      jobs[id] = 'new'
      return { job_id: id, episode_name: 'E' }
    })
  })
  afterEach(() => {
    vi.useRealTimers()
  })
  const last = () => `command:p${next}`
  const go = async (g: ReturnType<ReturnType<typeof setup>['gen']>) => {
    act(() => g.result.current.mutate({} as PodcastGenerationRequest))
    await wait(100)
  }
  const polls = async () => {
    api.listEpisodes.mockClear()
    await wait(60_000)
    return api.listEpisodes.mock.calls.length
  }

  it('A: generated from another page, list opened later', async () => {
    const s = setup()
    const g = s.gen()
    await go(g)
    const l = s.list()
    await wait(100)
    expect(l.result.current.episodes).toEqual([])
    jobs[last()] = 'completed'
    episodes = [ep('episode:1', 'completed')]
    await wait(15_100)
    expect(l.result.current.episodes).toHaveLength(1)
    expect(await polls()).toBe(0)
    l.unmount()
  })

  it('B: leave the page and come back while queued, cached list fresh', async () => {
    const s = setup()
    const l = s.list()
    const g = s.gen()
    await wait(100)
    await go(g)
    l.unmount()
    expect(await polls()).toBe(0)
    jobs[last()] = 'completed'
    episodes = [ep('episode:1', 'completed')]
    const l2 = s.list()
    await wait(15_100)
    expect(l2.result.current.episodes).toHaveLength(1)
    l2.unmount()
  })

  it('C: two jobs, one finishes first', async () => {
    const s = setup()
    const l = s.list()
    const g = s.gen()
    await wait(100)
    await go(g)
    const a = last()
    await go(g)
    jobs[a] = 'failed'
    await wait(15_100)
    expect(await polls()).toBeGreaterThan(2)
    jobs[last()] = 'canceled'
    await wait(15_100)
    expect(await polls()).toBe(0)
    l.unmount()
  })

  it('D: the status can never be read: polling does not end', async () => {
    const s = setup()
    const l = s.list()
    const g = s.gen()
    await wait(100)
    await go(g)
    jobs[last()] = new Error('500')
    episodes = [ep('episode:1', 'completed')]
    await wait(15_100)
    expect(l.result.current.episodes).toHaveLength(1)
    expect(await polls()).toBe(4)
    jobs[last()] = 'completed'
    await wait(15_100)
    l.unmount()
  })

  it('E: the list read after the job finished fails', async () => {
    const s = setup()
    const l = s.list()
    const g = s.gen()
    await wait(100)
    await go(g)
    jobs[last()] = 'completed'
    listDown = true
    await wait(25_000)
    console.log('PROBE E isError', l.result.current.isError)
    listDown = false
    episodes = [ep('episode:1', 'completed')]
    const n = await polls()
    console.log('PROBE E polls after', n, 'episodes', l.result.current.episodes.length)
    l.unmount()
  })
})
