import { ReactNode } from 'react'
import { act, renderHook } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import { describe, it, vi, beforeEach, afterEach } from 'vitest'
import { queryClient } from '@/lib/api/query-client'
import { useGeneratePodcast, usePodcastEpisodes, useRetryPodcastEpisode } from './use-podcasts'
import type { PodcastEpisode, PodcastGenerationRequest } from '@/lib/types/podcasts'

// Prints what happens instead of asserting it, so one file runs on the old and
// the new code. It uses the application's own query client and its retries.
const api = vi.hoisted(() => ({
  listEpisodes: vi.fn(),
  getJobStatus: vi.fn(),
  generatePodcast: vi.fn(),
  retryEpisode: vi.fn(),
}))
vi.mock('@/lib/api/podcasts', () => ({ podcastsApi: api }))
vi.mock('@/lib/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }))

const POLL = 15_000
const ep = (id: string, s: string) =>
  ({ id, name: 'E', job_status: s }) as unknown as PodcastEpisode
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const say = (name: string, value: unknown) =>
  console.log(`R83 ${name}: ${JSON.stringify(value)}`)

let jobs: Record<string, string>
let episodes: PodcastEpisode[]
let listDown: boolean
let n = 0

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
)
const openList = () => renderHook(() => usePodcastEpisodes(), { wrapper })
const openGen = () => renderHook(() => useGeneratePodcast(), { wrapper })
const ids = (l: ReturnType<typeof openList>) => l.result.current.episodes.map((e) => e.id)

async function generate(g: ReturnType<typeof openGen>) {
  act(() => g.result.current.mutate({} as PodcastGenerationRequest))
  await wait(100)
  return `command:q${n}`
}
async function calls(ms: number) {
  api.listEpisodes.mockClear()
  api.getJobStatus.mockClear()
  await wait(ms)
  return { list: api.listEpisodes.mock.calls.length, status: api.getJobStatus.mock.calls.length }
}

describe('r83 probe', () => {
  beforeEach(async () => {
    // A fresh module state per case is not possible with a static import, so
    // every case ends its own jobs before it returns.
    vi.useFakeTimers()
    queryClient.clear()
    jobs = {}
    episodes = []
    listDown = false
    api.listEpisodes.mockImplementation(async () => {
      if (listDown) throw new Error('list down')
      return episodes
    })
    api.getJobStatus.mockImplementation(async (id: string) => {
      const s = jobs[id] ?? 'completed'
      if (s === 'error') throw new Error('500')
      if (s === 'gone') {
        throw Object.assign(new Error('404'), { isAxiosError: true, response: { status: 404 } })
      }
      return s
    })
    api.generatePodcast.mockImplementation(async () => {
      const id = `command:q${++n}`
      jobs[id] = 'new'
      return { job_id: id, episode_name: 'E' }
    })
  })
  afterEach(async () => {
    // Let every job left over finish.
    jobs = {}
    listDown = false
    const l = openList()
    await wait(2 * POLL)
    l.unmount()
    vi.useRealTimers()
  })

  it('1 list fails once, react-query retries it', async () => {
    const l = openList()
    const g = openGen()
    await wait(100)
    const a = await generate(g)
    jobs[a] = 'completed'
    episodes = [ep('episode:1', 'completed')]
    api.listEpisodes.mockRejectedValueOnce(new Error('once'))
    await wait(POLL + 1_500)
    say('1 shown', ids(l))
    say('1 calls later', await calls(4 * POLL))
  })

  it('2 list fails through all retries, then works', async () => {
    const l = openList()
    const g = openGen()
    await wait(100)
    const a = await generate(g)
    jobs[a] = 'completed'
    episodes = [ep('episode:1', 'completed')]
    listDown = true
    await wait(POLL + 4_000)
    say('2 error on screen', l.result.current.isError)
    listDown = false
    await wait(2 * POLL)
    say('2 shown', ids(l))
    say('2 error after', l.result.current.isError)
    say('2 calls later', await calls(4 * POLL))
  })

  it('3 list never works again after the job finished', async () => {
    const l = openList()
    const g = openGen()
    await wait(100)
    const a = await generate(g)
    jobs[a] = 'completed'
    listDown = true
    await wait(POLL + 4_000)
    say('3 error on screen', l.result.current.isError)
    say('3 calls in 10 minutes', await calls(40 * POLL))
  })

  it('4 checks fail for ever with a 500, list working', async () => {
    const l = openList()
    const g = openGen()
    await wait(100)
    const a = await generate(g)
    jobs[a] = 'error'
    say('4 calls in first 10 minutes', await calls(40 * POLL))
    say('4 calls in next 10 minutes', await calls(40 * POLL))
    say('4 error on screen', l.result.current.isError)
  })

  it('5 the whole API down for 10 minutes, then the episode exists', async () => {
    const l = openList()
    const g = openGen()
    await wait(100)
    const a = await generate(g)
    jobs[a] = 'error'
    listDown = true
    await wait(40 * POLL)
    listDown = false
    jobs[a] = 'completed'
    episodes = [ep('episode:1', 'completed')]
    await wait(2 * POLL)
    say('5 shown', ids(l))
    say('5 calls later', await calls(4 * POLL))
  })

  it('6 two jobs, one check always fails, the other finishes', async () => {
    const l = openList()
    const g = openGen()
    await wait(100)
    const a = await generate(g)
    const b = await generate(g)
    jobs[a] = 'error'
    await wait(3 * POLL)
    jobs[b] = 'completed'
    episodes = [ep('episode:b', 'completed')]
    await wait(POLL + 100)
    say('6 shown', ids(l))
    say('6 calls in next minute', await calls(4 * POLL))
    await wait(20 * POLL)
    say('6 calls after 5 more minutes', await calls(4 * POLL))
  })

  it('7 two jobs, one check always fails, the other queued for 10 minutes', async () => {
    const l = openList()
    const g = openGen()
    await wait(100)
    const a = await generate(g)
    const b = await generate(g)
    jobs[a] = 'error'
    await wait(40 * POLL)
    jobs[b] = 'completed'
    episodes = [ep('episode:b', 'completed')]
    await wait(POLL + 100)
    say('7 shown', ids(l))
    say('7 calls later', await calls(4 * POLL))
  })

  it('8 two jobs, one generation failed, the other still running', async () => {
    const l = openList()
    const g = openGen()
    await wait(100)
    const a = await generate(g)
    const b = await generate(g)
    jobs[a] = 'failed'
    await wait(POLL)
    say('8 calls in next minute', await calls(4 * POLL))
    jobs[b] = 'completed'
    episodes = [ep('episode:b', 'completed')]
    await wait(POLL + 100)
    say('8 shown', ids(l))
    say('8 calls later', await calls(4 * POLL))
  })

  it('9 checks fail 19 times, work once, fail 19 times, then the job finishes', async () => {
    const l = openList()
    const g = openGen()
    await wait(100)
    const a = await generate(g)
    jobs[a] = 'error'
    await wait(19 * POLL)
    jobs[a] = 'new'
    await wait(POLL)
    jobs[a] = 'error'
    await wait(19 * POLL)
    jobs[a] = 'completed'
    episodes = [ep('episode:1', 'completed')]
    await wait(POLL)
    say('9 shown', ids(l))
  })

  it('10 checks fail for 6 minutes with the list working, then the job finishes', async () => {
    const l = openList()
    const g = openGen()
    await wait(100)
    const a = await generate(g)
    jobs[a] = 'error'
    await wait(24 * POLL)
    jobs[a] = 'completed'
    episodes = [ep('episode:1', 'completed')]
    await wait(2 * POLL)
    say('10 shown', ids(l))
  })

  it('11 page left while the finished job waits for a list, then opened again', async () => {
    const l = openList()
    const g = openGen()
    await wait(100)
    const a = await generate(g)
    jobs[a] = 'completed'
    episodes = [ep('episode:1', 'completed')]
    listDown = true
    await wait(POLL + 4_000)
    l.unmount()
    listDown = false
    say('11 calls while unmounted', await calls(4 * POLL))
    const again = openList()
    await wait(POLL + 100)
    say('11 shown', ids(again))
    say('11 calls later', await calls(4 * POLL))
    again.unmount()
  })

  it('12 page left in the middle of a poll', async () => {
    const l = openList()
    const g = openGen()
    await wait(100)
    const a = await generate(g)
    jobs[a] = 'completed'
    episodes = [ep('episode:1', 'completed')]
    let release = () => {}
    api.listEpisodes.mockImplementationOnce(
      () => new Promise((resolve) => { release = () => resolve(episodes) })
    )
    await wait(POLL)
    l.unmount()
    release()
    await wait(100)
    say('12 calls while unmounted', await calls(4 * POLL))
    const again = openList()
    await wait(100)
    say('12 shown at once', ids(again))
    await wait(POLL)
    say('12 shown after a poll', ids(again))
    again.unmount()
  })

  it('13 Generate pressed while a poll is in flight', async () => {
    const l = openList()
    const g = openGen()
    await wait(100)
    const a = await generate(g)
    jobs[a] = 'completed'
    episodes = [ep('episode:a', 'completed')]
    let release = () => {}
    api.listEpisodes.mockImplementationOnce(
      () => new Promise((resolve) => { release = () => resolve([]) })
    )
    await wait(POLL)
    const b = await generate(g)
    release()
    await wait(100)
    say('13 shown', ids(l))
    say('13 calls in next minute', await calls(4 * POLL))
    jobs[b] = 'completed'
    episodes = [ep('episode:a', 'completed'), ep('episode:b', 'completed')]
    await wait(POLL + 100)
    say('13 shown at the end', ids(l))
    say('13 calls later', await calls(4 * POLL))
  })

  it('14 a job the API no longer knows', async () => {
    const l = openList()
    const g = openGen()
    await wait(100)
    const a = await generate(g)
    jobs[a] = 'gone'
    say('14 calls in 10 minutes', await calls(40 * POLL))
    say('14 error on screen', l.result.current.isError)
  })

  it('15 two jobs, one no longer known, the other queued for 10 minutes', async () => {
    const l = openList()
    const g = openGen()
    await wait(100)
    const a = await generate(g)
    const b = await generate(g)
    jobs[a] = 'gone'
    await wait(POLL)
    say('15 calls in next minute', await calls(4 * POLL))
    await wait(36 * POLL)
    jobs[b] = 'completed'
    episodes = [ep('episode:b', 'completed')]
    await wait(POLL + 100)
    say('15 shown', ids(l))
    say('15 calls later', await calls(4 * POLL))
  })

  const err404 = () =>
    Object.assign(new Error('404'), { isAxiosError: true, response: { status: 404 } })
  const state = (l: ReturnType<typeof openList>) => ({
    ids: ids(l), error: l.result.current.isError, loading: l.result.current.isLoading,
  })

  it('16 a proxy answers 404 for everything for 5 minutes, then the API is back', async () => {
    const l = openList()
    const g = openGen()
    await wait(100)
    const a = await generate(g)
    jobs[a] = 'gone'
    const works = api.listEpisodes.getMockImplementation()
    api.listEpisodes.mockImplementation(async () => { throw err404() })
    await wait(20 * POLL)
    say('16 meanwhile', state(l))
    api.listEpisodes.mockImplementation(works!)
    jobs[a] = 'completed'
    episodes = [ep('episode:1', 'completed')]
    await wait(2 * POLL)
    say('16 shown', state(l))
    say('16 calls later', await calls(4 * POLL))
  })

  it('17 one 404 for the job while it is queued, the list working', async () => {
    const l = openList()
    const g = openGen()
    await wait(100)
    const a = await generate(g)
    jobs[a] = 'gone'
    await wait(POLL)
    jobs[a] = 'completed'
    episodes = [ep('episode:1', 'completed')]
    await wait(4 * POLL)
    say('17 shown', state(l))
  })

  it('18 the list answers one 404 right after the job finished', async () => {
    const l = openList()
    const g = openGen()
    await wait(100)
    const a = await generate(g)
    jobs[a] = 'completed'
    episodes = [ep('episode:1', 'completed')]
    api.listEpisodes.mockRejectedValueOnce(err404())
    await wait(2 * POLL)
    say('18 shown', state(l))
  })

  it('19 the list was never loaded, and fails after the job finished', async () => {
    const g = openGen()
    const a = await generate(g)
    jobs[a] = 'completed'
    listDown = true
    const l = openList()
    await wait(4_000)
    say('19 after the first failure', state(l))
    const seen: string[] = []
    for (let i = 0; i < 30; i++) {
      await wait(1_000)
      seen.push(l.result.current.isLoading ? 'L' : l.result.current.isError ? 'E' : '-')
    }
    say('19 each second', seen.join(''))
    listDown = false
    episodes = [ep('episode:1', 'completed')]
    await wait(2 * POLL)
    say('19 shown', state(l))
  })

  it('20 generation failed with no episode while the list is down for 5 minutes', async () => {
    const l = openList()
    const g = openGen()
    await wait(100)
    const a = await generate(g)
    jobs[a] = 'failed'
    listDown = true
    await wait(20 * POLL)
    listDown = false
    await wait(2 * POLL)
    say('20 at the end', state(l))
    say('20 calls later', await calls(4 * POLL))
  })

  it('21 Refresh pressed during a poll that finishes the job, and that new read fails', async () => {
    const l = openList()
    const g = openGen()
    await wait(100)
    const a = await generate(g)
    jobs[a] = 'completed'
    episodes = [ep('episode:1', 'completed')]
    let release = () => {}
    api.listEpisodes.mockImplementationOnce(
      () => new Promise((resolve) => { release = () => resolve(episodes) })
    )
    await wait(POLL)
    listDown = true
    act(() => { void l.result.current.refetch() })
    release()
    await wait(4_000)
    say('21 after the failure', state(l))
    listDown = false
    await wait(2 * POLL)
    say('21 at the end', state(l))
  })

  it('22 Refresh pressed while a finished job waits for the list', async () => {
    const l = openList()
    const g = openGen()
    await wait(100)
    const a = await generate(g)
    jobs[a] = 'completed'
    episodes = [ep('episode:1', 'completed')]
    listDown = true
    await wait(POLL + 4_000)
    listDown = false
    act(() => { void l.result.current.refetch() })
    await wait(100)
    say('22 shown', state(l))
    say('22 calls later', await calls(4 * POLL))
  })

  it('23 Generate pressed while a finished job waits for the list', async () => {
    const l = openList()
    const g = openGen()
    await wait(100)
    const a = await generate(g)
    jobs[a] = 'completed'
    listDown = true
    await wait(POLL + 4_000)
    listDown = false
    episodes = [ep('episode:a', 'completed')]
    const b = await generate(g)
    say('23 shown', state(l))
    jobs[b] = 'completed'
    episodes = [ep('episode:a', 'completed'), ep('episode:b', 'completed')]
    await wait(POLL + 100)
    say('23 at the end', state(l))
    say('23 calls later', await calls(4 * POLL))
  })

  it('24 Retry, and the list fails when the new job finished', async () => {
    episodes = [ep('episode:old', 'failed')]
    const l = openList()
    const r = renderHook(() => useRetryPodcastEpisode(), { wrapper })
    await wait(100)
    api.retryEpisode.mockImplementation(async () => {
      jobs['command:r'] = 'new'
      episodes = []
      return { job_id: 'command:r', message: 'ok' }
    })
    act(() => r.result.current.mutate('episode:old'))
    await wait(100)
    say('24 while queued', state(l))
    jobs['command:r'] = 'completed'
    episodes = [ep('episode:new', 'completed')]
    listDown = true
    await wait(POLL + 4_000)
    say('24 after the failure', state(l))
    listDown = false
    await wait(2 * POLL)
    say('24 at the end', state(l))
    say('24 calls later', await calls(4 * POLL))
  })
})
