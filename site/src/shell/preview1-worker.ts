import { bootstrap, preview1Executor, type RuntimeWorkerRequest } from 'waffle/browser/worker'

globalThis.onmessage = (event: MessageEvent<RuntimeWorkerRequest>) => {
  void bootstrap(event.data, preview1Executor)
}
