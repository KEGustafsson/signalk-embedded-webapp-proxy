import { readAddress, splitAddress } from '../src/shared/address'

describe('readAddress', () => {
  it.each([
    ['192.168.1.5:3000', ['http://192.168.1.5:3000', 'https://192.168.1.5:3000']],
    ['  nas.local ', ['http://nas.local', 'https://nas.local']],
    ['nas.local:9443', ['https://nas.local:9443', 'http://nas.local:9443']],
    ['nas.local:9443?tab=1', ['https://nas.local:9443?tab=1', 'http://nas.local:9443?tab=1']],
    [':1880', ['http://127.0.0.1:1880', 'https://127.0.0.1:1880']],
    ['1880/ui', ['http://127.0.0.1:1880/ui', 'https://127.0.0.1:1880/ui']],
    ['8080?action=stream', ['http://127.0.0.1:8080?action=stream', expect.any(String)]],
    ['HTTPS://nas', ['https://nas', 'http://nas']],
    // Slips of the finger.
    ['http:/192.168.1.5', ['http://192.168.1.5', 'https://192.168.1.5']],
    ['http//nas:80/x', ['http://nas:80/x', 'https://nas:80/x']],
    ['http:\\\\nas', ['http://nas', 'https://nas']],
    ['ftp://nas', ['ftp://nas']],
  ])('reads "%s"', (typed, addresses) => {
    expect(readAddress(typed)).toEqual(addresses)
  })
})

describe('splitAddress', () => {
  it.each([
    ['http://nas', 'http://nas/', undefined],
    ['http://nas:3000/', 'http://nas:3000/', undefined],
    ['http://nas:3000/login', 'http://nas:3000/', 'login'],
    [
      'http://nas:3000/d/abc/engine?orgId=1&kiosk',
      'http://nas:3000/',
      'd/abc/engine?orgId=1&kiosk',
    ],
    ['http://nas:1880/#flow/1', 'http://nas:1880/', '#flow/1'],
    ['http://nas:8080/?action=stream', 'http://nas:8080/', '?action=stream'],
    ['http://nas//other/', 'http://nas/', 'other/'],
  ])('keeps the page of "%s" apart from the app', (address, url, startPage) => {
    expect(splitAddress(address)).toEqual(startPage === undefined ? { url } : { url, startPage })
  })
})
