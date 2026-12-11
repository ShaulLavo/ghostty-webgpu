// A fetch mock receives a string, a URL or a Request, and String() on a Request is "[object Request]".
export function requestUrl(input: RequestInfo | URL): string {
  return input instanceof Request ? input.url : String(input)
}
