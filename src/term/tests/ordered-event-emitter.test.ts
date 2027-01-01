import { expect, it } from 'vitest'
import { OrderedEventEmitter } from '../ordered-event-emitter.js'

function record(
  emitter: OrderedEventEmitter<string>,
  heard: string[],
  act?: (event: string) => void,
) {
  return emitter.subscribe((event) => {
    heard.push(event)
    act?.(event)
  })
}

it('keeps three listeners in order when two of them cause more events', () => {
  const emitter = new OrderedEventEmitter<string>()
  const heard: string[][] = [[], [], []]
  const onReturn: string[][][] = []
  const emit = (event: string) => {
    emitter.emit(event)
    onReturn.push(heard.map((events) => events.slice()))
  }
  record(emitter, heard[0]!, (event) => event === 'a' && emit('b'))
  record(emitter, heard[1]!, (event) => event === 'a' && emit('c'))
  record(emitter, heard[2]!)
  emitter.emit('a')
  const all = ['a', 'b', 'c']
  expect(heard).toEqual([all, all, all])
  expect(onReturn).toEqual([
    [all, all, all],
    [all, all, all],
  ])
})

it('lets a listener added or removed by another one join or leave between two events', () => {
  const emitter = new OrderedEventEmitter<string>()
  const first: string[] = []
  const removed: string[] = []
  const added: string[] = []
  record(emitter, first, (event) => {
    if (event !== 'a') return
    record(emitter, added)
    emitter.emit('b')
  })
  emitter.subscribe((event) => event === 'a' && leaving.dispose())
  const leaving = record(emitter, removed)
  emitter.emit('a')
  expect({ first, removed, added }).toEqual({
    first: ['a', 'b'],
    removed: ['a', 'b'],
    added: ['b'],
  })
})

it('keeps the order past a listener that throws', () => {
  const causes: unknown[] = []
  const emitter = new OrderedEventEmitter<string>((cause) => causes.push(cause))
  const later: string[] = []
  const failure = new Error('listener failed')
  emitter.subscribe((event) => {
    if (event === 'a') emitter.emit('b')
    throw failure
  })
  record(emitter, later)
  emitter.emit('a')
  emitter.emit('c')
  expect(later).toEqual(['a', 'b', 'c'])
  expect(causes).toEqual([failure, failure, failure])
})

it('sends held events before a later one and then only once', () => {
  const emitter = new OrderedEventEmitter<string>()
  const heard: string[] = []
  record(emitter, heard)
  const releases = [emitter.hold('a'), emitter.hold('b')]
  expect(heard).toEqual([])
  emitter.emit('c')
  expect(heard).toEqual(['a', 'b', 'c'])
  for (const release of releases) release()
  emitter.emit('d')
  expect(heard).toEqual(['a', 'b', 'c', 'd'])
})

it('delivers every event before a running one when a listener disposes the emitter', () => {
  const emitter = new OrderedEventEmitter<string>()
  const heard: string[][] = [[], []]
  record(emitter, heard[0]!, (event) => event === 'a' && emitter.dispose())
  record(emitter, heard[1]!)
  const releases = [emitter.hold('a'), emitter.hold('b')]
  emitter.emit('c')
  for (const release of releases) release()
  const all = ['a', 'b', 'c']
  expect(heard).toEqual([all, all])
})

it('drops held events that nothing delivers when it is disposed', () => {
  const emitter = new OrderedEventEmitter<string>()
  const heard: string[][] = [[], []]
  record(emitter, heard[0]!, (event) => event === 'a' && emitter.dispose())
  record(emitter, heard[1]!)
  const releases = [emitter.hold('a'), emitter.hold('b')]
  for (const release of releases) release()
  expect(heard).toEqual([['a'], ['a']])
})
