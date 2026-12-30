import '../../../dist/worker/entry.js'

/** Reports, in order, each frame barrier and each WebGL context this worker ends. */
const channel = new BroadcastChannel(new URL(location.href).searchParams.get('channel')!)
const getContext = OffscreenCanvas.prototype.getContext
OffscreenCanvas.prototype.getContext = function (
  this: OffscreenCanvas,
  contextId: string,
  attributes?: unknown,
) {
  if (contextId === 'bitmaprenderer') channel.postMessage('barrier')
  return Reflect.apply(getContext, this, [contextId, attributes])
} as typeof getContext
const getExtension = WebGL2RenderingContext.prototype.getExtension
WebGL2RenderingContext.prototype.getExtension = function (
  this: WebGL2RenderingContext,
  name: string,
) {
  if (name === 'WEBGL_lose_context') channel.postMessage('end')
  return Reflect.apply(getExtension, this, [name])
} as typeof getExtension
