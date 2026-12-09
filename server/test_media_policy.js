'use strict';

const assert = require('assert');
const Policy = require('./media_policy');

process.env.KM_MEDIA_ALLOWLIST = 'cdn.example.com, example.com';
assert.strictEqual(Policy.externalMediaUrl('https://cdn.example.com/movie.mp4').startsWith('https://cdn.example.com/'), true);
assert.strictEqual(Policy.externalMediaUrl('http://cdn.example.com/movie.mp4'), '');
assert.strictEqual(Policy.externalMediaUrl('https://evil.example.net/x.mp4'), '');
assert.strictEqual(Policy.externalMediaUrl('https://user:pass@cdn.example.com/x.mp4'), '');
assert.strictEqual(Policy.localMediaPath('/media/demo.mp4'), '/media/demo.mp4');
assert.strictEqual(Policy.localMediaPath('/media/../secret.mp4'), '');
console.log('media_policy tests: 6/6');
