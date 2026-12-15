import assert from 'node:assert/strict'
import test from 'node:test'
import {
  personalBaselineFromStatus,
  personalCredentialWritePath,
} from '../src/lib/appAccessWriteContract.ts'

test('0/0 is a valid baseline for first creation', () => {
  assert.deepEqual(
    personalBaselineFromStatus({
      personalCredentialId: '0',
      personalCredentialVersion: '0',
    }),
    { id: '0', version: '0' },
  )
})

test('existing row baseline is preserved as strings', () => {
  assert.deepEqual(
    personalBaselineFromStatus({
      personalCredentialId: '4250810422968086528',
      personalCredentialVersion: '7',
    }),
    { id: '4250810422968086528', version: '7' },
  )
})

for (const [label, status] of [
  ['missing both', {}],
  ['missing id', { personalCredentialVersion: '2' }],
  ['missing version', { personalCredentialId: '123' }],
  ['empty id', { personalCredentialId: '', personalCredentialVersion: '2' }],
  ['empty version', { personalCredentialId: '123', personalCredentialVersion: '' }],
  ['null status', null],
]) {
  test(`missing baseline fails closed: ${label}`, () => {
    assert.equal(personalBaselineFromStatus(status), null)
  })
}

test('new writes use the route absent from old adm', () => {
  assert.equal(
    personalCredentialWritePath('21'),
    '/adm/my/app-access/21/credential',
  )
  assert.equal(
    personalCredentialWritePath('21/../22'),
    '/adm/my/app-access/21%2F..%2F22/credential',
  )
})
