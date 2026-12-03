export const frameworkRelease = Object.freeze({
  name: '@waffle-os/runtime',
  version: '0.0.172',
  hostInterface: 4,
  source: 'dee4cd6a12c19196be619372e74912bfde82a8be',
  integrity:
    'sha512-L7MUvtiCm2MFB9Ig+t9w6reP2y97DEF5yyFQ4vcLghSnLAj2O5Y569ETkNnDzxW0lKScvsHc928cf/m7LCSXyg==',
})

export const frameworkRelayRelease = Object.freeze({
  name: '@waffle-os/relay',
  version: frameworkRelease.version,
  hostInterface: frameworkRelease.hostInterface,
  source: frameworkRelease.source,
  integrity:
    'sha512-5oeP1GzIZNUlanBLnfYBJHHoNMyNlVweIcGX9pQKREIoYPCV6bsZyEJrQnlHTz08f2VKXKWo1qDnR8+arptg7A==',
})

export const frameworkProgramsRelease = Object.freeze({
  version: '0.0.25',
  hostInterface: frameworkRelease.hostInterface,
  source: '6b27558d10a1870b9ae76fad99dbafd69222c62b',
})

export const frameworkBaseRelease = Object.freeze({
  name: '@waffle-os/base',
  version: frameworkProgramsRelease.version,
  hostInterface: frameworkProgramsRelease.hostInterface,
  source: frameworkProgramsRelease.source,
  integrity:
    'sha512-gcsnW5HPjk/M6YHW0w8oGA6VybvAfH8g6L76BtN+MLn/deMIZb/86/cmcQy3X83/KR8xXFCpom3Zh7vKI9w/dw==',
})
