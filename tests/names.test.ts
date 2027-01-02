import { expect, test } from 'vitest';
import { decent, mild } from '../server/names';

test('offensive names are refused, however they are dressed up', () => {
  const bad = [
    'fuck',
    'FuCk3r',
    'f.u.c.k',
    'f u c k',
    'fuuuuck',
    'sh1t head',
    'xXbitchXx',
    'fuсk',
    'n1gger',
    'Hitler',
    'H1tler',
    'Nazi 7',
    'kkk',
    '1488',
  ];
  expect(bad.filter(decent)).toEqual([]);
});
test('ordinary names are left alone', () => {
  const good = [
    'Ada',
    'Bo',
    'Cassandra',
    'Hancock',
    'Essex',
    'Scunthorpe',
    'Dickson',
    'Zoë',
    'Søren',
    'Player 88',
    'A B C',
    'Nazir',
    'Ignazio',
    'Matsushita',
    'Assassin',
    'Grape',
    'Therapist',
    'Torpedo',
    'Isis2',
    'Мария',
    '玩家',
    'Class Act',
    'Mishit',
  ];
  expect(good.filter(n => !decent(n))).toEqual([]);
});
test('offensive words in the chat are starred out, and the rest is left alone', () => {
  expect(mild('nice shot, who has the flag?')).toBe('nice shot, who has the flag?');
  expect(mild('what the fuck was that')).toBe('what the **** was that');
  expect(mild('f u c k')).toBe('***');
});
