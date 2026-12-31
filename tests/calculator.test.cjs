/** The calculator: its arithmetic, the words it takes, its keys, and every way of reaching them. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { shellEnv, appLoader } = require('./helpers/shell-env.cjs');

const load = appLoader({});
const sums = load('apps/calculator/sum');
const { readSpokenSum } = load('apps/calculator/spoken-sum');
const { answerLocally: askEngine, notationIn, questionAnswerer } = load('apps/calculator/questions');

const answerLocally = (question) => askEngine(question)?.text ?? null;
const show = (sum) => sums.numberLine(sums.formatNumber(sums.evaluateSum(sum)));
const problem = (sum) => { try { sums.evaluateSum(sum); return null; } catch (error) { return error.problem ?? String(error); } };
/** What a sum in words comes to, as shown; null when it isn't understood. */
const spoken = (text) => {
  const read = readSpokenSum(text);
  return read && show(sums.completeSum(read.sum)) + (read.unit ?? '');
};
const settle = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// Arithmetic

test('sums are exact, in the right order', () => {
  for (const [sum, answer] of Object.entries({
    '0.1+0.2': '0.3', '2+3×4': '14', '(2+3)×4': '20', '1÷3×3': '1', '10÷4': '2.5', '1÷3': '0.3333333333', '2÷3': '0.6666666667',
    '8÷4÷2': '1', '10−4−3': '3', '−5+3': '−2', '5×−3': '−15', '−2^2': '−4', '2^3^2': '512', '2^−2': '0.25', '√9': '3', '√2×√2': '2', '√(9÷16)': '0.75',
    '0^0': '1', '(−1)^999999999': '−1', '1^99999999999999': '1', '4^0.5': '2', '2^0.5': '1.414213562', '.5+.5': '1', '5.+1': '6', '1.005×100': '100.5',
  })) assert.equal(show(sum), answer, sum);
});

test('percentages mean what people mean by them', () => {
  for (const [sum, answer] of Object.entries({
    '200+10%': '220', '200−15%': '170', '18%×64': '11.52', '64×18%': '11.52', '50%': '0.5', '10%+5%': '0.15', '100+10%+10%': '121',
    '200+10%×50': '205', '80÷20%': '400', '(100+100)+50%': '300', '100+−10%': '90', '5+(10%)': '5.1',
  })) assert.equal(show(sum), answer, sum);
});

test('numbers read as people write them, the very big and small as powers of ten', () => {
  for (const [sum, text] of Object.entries({
    '1234567×1000': '1,234,567,000', '999999999999999+0': '999,999,999,999,999', '999999999999999+1': '1 × 10¹⁵', '9999999999×9999999999': '9.999999998 × 10¹⁹',
    '2^100': '1.2676506 × 10³⁰', '1÷1000000': '0.000001', '1÷10000000': '1 × 10⁻⁷', '1÷3÷1000000000': '3.333333333 × 10⁻¹⁰', '0−1234.5': '−1,234.5',
    '1234567.891234+0': '1,234,567.891234', '100÷3': '33.33333333', '99999999999÷99999999999.5': '1', '5−5': '0',
    '(10^20−1)+0': '1 × 10²⁰', '1−1÷10^30': '1',
  })) assert.equal(show(sum), text, sum);
});

test('what has no answer says why, at once', () => {
  assert.equal(problem('5÷0'), 'divided-by-zero');
  assert.equal(problem('5÷(3−3)'), 'divided-by-zero');
  assert.equal(problem('0^−1'), 'divided-by-zero');
  assert.equal(problem('√−4'), 'unreadable');
  assert.equal(problem('√(0−4)'), 'not-real');
  assert.equal(problem('(0−8)^0.5'), 'not-real');
  const started = Date.now();
  for (const sum of ['9^9^9', '9^999999999999', '(1÷7)^99999', '2^(2^40)', '1.0000001^99999999', '10^300^0.99999']) {
    const reason = problem(sum);
    assert.ok(reason === 'too-big' || reason === null, `${sum}: ${reason}`);
  }
  assert.ok(Date.now() - started < 1000);
  for (const sum of ['', '+', '5+', '(5', '5)', '()', '1.2.3', '5 5', '..', '%', '5%%%5', '×5', 'abc', '√', '@']) assert.equal(problem(sum), 'unreadable', sum);
});

test('random sums agree with ordinary arithmetic', () => {
  let seed = 7;
  const random = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const make = (depth) => {
    if (depth === 0 || random(4) === 0) return `${random(500)}${random(3) ? '' : `.${1 + random(99)}`}`;
    const inner = `${make(depth - 1)}${'+−×÷'[random(4)]}${make(depth - 1)}`;
    return random(2) ? `(${inner})` : inner;
  };
  let compared = 0;
  for (let i = 0; i < 3000; i++) {
    const sum = make(3);
    const expected = Number(new Function(`return ${sum.replaceAll('−', '-').replaceAll('×', '*').replaceAll('÷', '/')}`)());
    if (!Number.isFinite(expected)) { assert.equal(problem(sum), 'divided-by-zero', sum); continue; }
    const { n, d } = (() => { try { return sums.evaluateSum(sum); } catch (error) { return { n: null, d: error.problem }; } })();
    if (n === null) continue; // Exactly zero underneath, which a double only comes near.
    const actual = Number((n * 10n ** 30n) / d) / 1e30;
    assert.ok(Math.abs(actual - expected) <= 1e-6 * Math.max(1, Math.abs(expected)), `${sum}: ${actual} against ${expected}`);
    compared++;
  }
  assert.ok(compared > 2000);
});

// ---------------------------------------------------------------------------
// Words

test('sums the way they are said', () => {
  for (const [text, answer] of Object.entries({
    "what's 18 percent of 64": '11.52', 'What is 18% of 64?': '11.52', '45 times 12 plus 9': '549', '45 * 12 + 9 =': '549', 'forty-five times twelve, plus nine': '549',
    'one hundred and twenty three plus seven': '130', 'two million three hundred thousand plus one': '2,300,001', '2.5 million divided by 4': '625,000', '3.5k + 200': '3,700',
    'one point five times two': '3', 'three point one four times two': '6.28', 'point five times 8': '4', 'half of 90': '45', 'a third of 90': '30', 'two thirds of 90': '60',
    'three quarters of 80': '60', 'one and a half times 3': '4.5', 'double 45': '90', '7 x 8': '56', '7×8÷2': '28', '6 by 7': '42', 'sixteen over four': '4',
    'what is 20% off 80': '64', '20 percent discount on 80': '64', '15 percent tip on 48': '7.2', '48 plus 15 percent tip': '55.2', 'add 20% to 50': '60',
    'take 5 from 20': '15', 'subtract 5 plus 2 from 20': '13', 'split 84 by 4': '21', 'divide 84 by 4 plus 1': '22', 'multiply 6 by 7': '42',
    '2 to the power of 10': '1,024', '2 to the 10th power': '1,024', 'two to the fifth power': '32', '12 squared': '144', 'square 12': '144', 'the square root of 144': '12',
    'what percent of 80 is 20': '25%', '20 is what percent of 80': '25%', '$1,250.50 + $20': '1,270.5', '(3+4)*2': '14', 'open bracket 3 plus 4 close bracket times 2': '14',
    'five times to': '10', 'a dozen times 3': '36', '12 dozen': '144', "what's a 15% tip on 48": '7.2', '-5+3': '−2', '5 - -3': '8', '1,234,567 + 1': '1,234,568',
    '12345678901234567 - 12345678901234566': '1', 'ninety nine percent of 1.5 million': '1,485,000', 'a hundred and five times two': '210',
  })) assert.equal(spoken(text), answer, text);
});

test('sentences with several steps are taken in the order they are said', () => {
  for (const [text, answer] of Object.entries({
    '20 percent off 80 times 3': '192', '15 plus 20% off 80': '79', '100 minus 20% off 80': '36', '20% off 80 plus 5': '69', '20% off half of 80': '32',
    'take 20 percent off 80': '64', 'take 5 off 20': '15', 'take 20% off 80 and add 10': '74', 'subtract 5 from 20% off 80': '59', 'subtract 5 minus 2 from 20': '17',
    'add 5 to 10 and multiply by 2': '30', 'add 20% to 50 and add 5': '65', 'add 5 to 10 plus 3': '18', 'take 5 from 20 and add 3': '18', '10 plus 5 then times 2': '30',
    '48 plus 15 percent tip, then divide by 2': '27.6', '48 plus 15 percent of 60': '57', '-5 + 3 and multiply by 2': '−4', '100 times 2 and then add 10%': '220',
    'square 5 plus 3': '28', 'halve 10 plus 4': '9', 'divide 5 into 100': '20', 'split 84 into 4': '21',
    'one point twenty five times 4': '5', 'three point one four one five times 1': '3.1415', '1,00,000 + 5': '100,005', '12,34,567 + 1': '1,234,568', '1,5 + 1': '2.5',
  })) assert.equal(spoken(text), answer, text);
});

test('any number of steps come to what they do one after the other', () => {
  const steps = {
    'and add': (value, by) => value + by, 'then subtract': (value, by) => value - by, 'and then multiply by': (value, by) => value * by, 'then divide by': (value, by) => value / by,
    'and add N percent': (value, by) => value * (1 + by / 100), 'then take away N percent': (value, by) => value * (1 - by / 100),
  };
  let seed = 11;
  const random = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  for (let i = 0; i < 2000; i++) {
    let value = 1 + random(500), text = `${value}`;
    if (random(3) === 0) { const by = 1 + random(9); text = `add ${by} to ${value}`; value += by; }
    for (let count = 1 + random(4); count > 0; count--) {
      const [step, work] = Object.entries(steps)[random(6)], by = 1 + random(40);
      text += step.includes('N') ? ` ${step.replace('N', by)}` : ` ${step} ${by}`;
      value = work(value, by);
    }
    const { n, d } = sums.evaluateSum(readSpokenSum(text)?.sum ?? '');
    const actual = Number((n * 10n ** 20n) / d) / 1e20;
    assert.ok(Math.abs(actual - value) <= 1e-9 * Math.max(1, Math.abs(value)), `${text}: ${actual} against ${value}`);
  }
});

test('what could be meant in two ways, or is not a sum, is left to the engine or a model', () => {
  for (const text of ['4! / 2!', '5! + 1', '52! / (5! * 47!)', '(2+1)! + 1', '2x - 3', '2 x -3', '2x', '2x^2', 'x - 3', '48 plus 15 percent tip divided by 2', '48 plus 15 percent times 60',
    'add 20% to 50 plus 5', 'add 5 to 10 times 2', 'take 20% off 80 plus 5', 'add 5 to 20 plus 10%', 'divide 100 into 4', 'plus 5 then times 2', '45 times and then plus 3', '20% off (30 + 50)', 'square (3 + 4) + 1',
  ]) assert.equal(readSpokenSum(text), null, text);
  assert.equal(spoken('48 + 15% * 60'), '57', 'written down, × goes first');
});

test('Farsi numbers, digits and signs', () => {
  for (const [text, answer] of Object.entries({
    '۱۲+۵': '17', '۱۸ درصد ۶۴': '11.52', 'هجده درصد از شصت و چهار': '11.52', 'چهل و پنج ضربدر دوازده به علاوه نه': '549',
    'سیصد و بیست و پنج منهای صد': '225', 'دو هزار و پانصد تقسیم بر ده': '250', '٣٤ + ٦': '40', 'سه ممیز پنج ضرب در دو': '7',
  })) assert.equal(spoken(text), answer, text);
});

test('one unit into another', () => {
  for (const [text, answer] of Object.entries({
    '5 feet in cm': '152.4 cm', 'how many cm in 5 feet': '152.4 cm', '5 foot 10 in cm': '177.8 cm', '212 fahrenheit to celsius': '100°C', '100 c to f': '212°F',
    '-40 degrees celsius to fahrenheit': '−40°F', 'minus 40 celsius to fahrenheit': '−40°F', 'how many fahrenheit in -10 celsius': '14°F', '90 minutes in hours': '1.5 h', 'five miles in kilometers': '8.04672 km',
  })) assert.equal(spoken(text), answer, text);
  assert.equal(readSpokenSum('5 feet in kilos'), null);
});

test('one word it does not know, and it is not a sum', () => {
  for (const text of ['', '   ', '...', 'hello there', 'what time is it', 'call mom at 5', '5 apples plus 3', 'five six', '5 10', '5 and 3', '2x is 10', '2x+7=19', 'is 91 prime',
    'plus plus', '20% off', 'times', 'constructor', 'one hundred and constructor', '__proto__ + 1', 'toString', '5 in cm', '1e30*1e30', '80 with 20% discount', 'half', '5; process.exit()',
    'x'.repeat(5000), '9'.repeat(5000), '('.repeat(150)]) {
    const read = readSpokenSum(text);
    if (text === 'half') { assert.equal(read.sum, '0.5'); continue; }
    if (read === null) continue;
    assert.equal(sums.completeSum(read.sum) === '' ? 'unreadable' : problem(sums.completeSum(read.sum)), 'unreadable', `${text} read as ${read.sum}`);
  }
});

test('nothing typed can break it', () => {
  const pieces = ['5', '12', '.', '%', '(', ')', '+', '-', '*', '/', '^', 'of', 'off', 'and', 'point', 'hundred', 'thousand', 'half', 'that', 'x', 'to', 'percent', 'minus', 'what', 'is', '=', '√', '\ue000', '👓', '\u0000', '۵', 'و', 'a', 'third', 'dozen', 'from', 'take', 'k'];
  let seed = 3;
  const random = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  for (let i = 0; i < 20000; i++) {
    const text = Array.from({ length: 1 + random(9) }, () => pieces[random(pieces.length)]).join(random(3) ? ' ' : '');
    const read = readSpokenSum(text);
    if (read) problem(sums.completeSum(read.sum.replaceAll('@', '1')));
  }
});

// ---------------------------------------------------------------------------
// Questions that aren't sums

test('the engine answers what it is sure of, and keeps quiet otherwise', () => {
  assert.equal(answerLocally('2x+7=19'), 'x = 6');
  assert.equal(answerLocally('solve x squared minus 5x plus 6 equals 0'), 'x = 2,  x = 3');
  assert.equal(answerLocally('is 91 prime'), '91 is not prime');
  assert.equal(answerLocally('sine of 30 degrees'), '0.5');
  for (const question of ['hello there', '1e30*1e30', '5 factorial', 'the hypotenuse of 3 and 4', 'graph it', 'explain it', 'clear', 'call mom', '3.5k more']) {
    assert.equal(answerLocally(question), null, question);
  }
});

test('inequalities, expressions and equations without an answer are answered too', () => {
  for (const [question, answer] of Object.entries({
    '2x + 3 > 7': 'x > 2', 'simplify 2x + 3x': '5*x', '2x - 3': '2*x - 3', 'x^2 + 1 = 0': 'No real solution', 'x^2 = 2': 'x = 1/2*sqrt(8),  x = (-1/2)*sqrt(8)',
    '4! / 2!': '12', '52! / (5! * 47!)': '2598960', '0x = 5': 'No solution',
  })) assert.equal(answerLocally(question), answer, question);
  // Read as letters times each other, or with two unknowns: nothing it can be sure of.
  for (const question of ['5 apples plus 3', '48 plus 15 percent tip divided by 2', 'x + y = 3']) assert.equal(answerLocally(question), null, question);
});

test('a model only puts the question as a sum, and is asked last', async () => {
  const asked = [];
  const answer = questionAnswerer(async (question) => { asked.push(question); return '```\n1000 * 1.05^3\n```'; });
  assert.equal((await answer('is 91 prime')).text, '91 is not prime');
  assert.deepEqual(asked, []);
  assert.deepEqual(await answer('a thousand at five percent for three years'), { text: '1000 * 1.05^3', reading: null, isSum: true });
  assert.equal((await questionAnswerer(async () => '3x = 12')('what times three is a dozen')).text, 'x = 4');
  for (const reply of [null, '', 'none', 'None.', 'I am sorry, I cannot help with that.', `The answer is 5 ${'because '.repeat(30)}`]) {
    assert.equal(notationIn(reply), null, String(reply));
  }
});

// ---------------------------------------------------------------------------
// The keys

function model({ answer = async () => null, settings = {} } = {}) {
  const env = shellEnv({ settings });
  const { CalculatorModel, HISTORY_KEY } = env.load('apps/calculator/calculator-model');
  const { numberLine } = env.load('apps/calculator/sum');
  const calculator = new CalculatorModel(answer);
  const display = () => {
    const shown = calculator.answer;
    return [calculator.sumLine, shown === null ? '' : shown.kind === 'words' ? shown.text : numberLine(shown.number) + shown.unit];
  };
  const press = (keys) => { for (const key of Array.isArray(keys) ? keys : keys) calculator.press(key === '<' ? 'backspace' : key === '(' || key === ')' ? '( )' : key); return display(); };
  return { calculator, press, display, env, HISTORY_KEY, fresh: () => new CalculatorModel(answer) };
}

test('the answer is there with every key', () => {
  const { press } = model();
  assert.deepEqual(press(''), ['', '0']);
  assert.deepEqual(press('45'), ['', '45']);
  assert.deepEqual(press('×'), ['45 ×', '45']);
  assert.deepEqual(press('1'), ['45 × 1', '45']);
  assert.deepEqual(press('2'), ['45 × 12', '540']);
  assert.deepEqual(press('+'), ['45 × 12 +', '540']);
  assert.deepEqual(press('9'), ['45 × 12 + 9', '549']);
  assert.deepEqual(press('='), ['45 × 12 + 9 =', '549']);
});

test('keys do the sensible thing in the wrong order', () => {
  const cases = [
    ['007', '', '7'], ['0.50', '', '0.50'], ['1..2', '', '1.2'], ['.5', '', '0.5'], ['1234567', '', '1,234,567'], ['+5', '', '5'], ['×÷=', '', '0'],
    ['5+×2', '5 × 2', '10'], ['5×−2', '5 × −2', '−10'], ['5×−+2', '5 + 2', '7'], ['5−−2', '5 − 2', '3'], ['−5+2', '−5 + 2', '−3'], ['−', '', '−'], ['−5', '', '−5'], ['−.5', '', '−0.5'], ['−1234', '', '−1,234'],
    ['(2+3)×4', '(2 + 3) × 4', '20'], ['2(3', '2 × (3', '6'], ['(2)3', '(2) × 3', '6'], ['50%2', '50% × 2', '1'], ['((2+3', '((2 + 3', '5'],
    ['200+10%', '200 + 10%', '220'], ['5%', '5%', '0.05'], ['%', '', '0'], ['12<', '', '1'], ['12<<<', '', '0'], ['5+<', '', '5'], ['12+3C', '', '0'],
    ['5÷0', '5 ÷ 0', "Can't divide by zero"], ['5÷0.', '5 ÷ 0.', ''], ['5÷0.5', '5 ÷ 0.5', '10'], ['5÷0=', '5 ÷ 0', "Can't divide by zero"], ['5÷0<2', '5 ÷ 2', '2.5'],
    ['5+3+=', '5 + 3 =', '8'], ['(5+3=', '(5 + 3) =', '8'], ['5=', '', '5'],
  ];
  for (const [keys, sum, answer] of cases) assert.deepEqual(model().press(keys), [sum, answer], keys);
});

test('after an answer: a digit starts over, an operator goes on, backspace takes the sum up again', () => {
  assert.deepEqual(model().press('5+3=2'), ['', '2']);
  assert.deepEqual(model().press('5+3=×2'), ['8 × 2', '16']);
  assert.deepEqual(model().press('5+3=<4'), ['5 + 4', '9']);
  assert.deepEqual(model().press('1÷3=×3='), ['0.3333333333 × 3 =', '1'], 'exact however it was shown');
  assert.deepEqual(model().press('1−3=%'), ['−2%', '−0.02']);
  assert.deepEqual(model().press('5+3==='), ['5 + 3 =', '8']);
  assert.deepEqual(model().press('5+3=×<<'), ['', '0'], 'an answer goes in one');
});

test('a key held down stops somewhere', () => {
  const { press, display } = model();
  press('9'.repeat(500));
  assert.ok(display()[1].length < 100);
  assert.deepEqual(model().press('('.repeat(300)).length, 2);
});

test('earlier answers are kept, for the next time too, and can be used again', () => {
  const m = model();
  m.press('1÷3='); m.press('C'); m.press('2+2C'); m.press('7C'); m.press('5÷0C'); m.press('6+C');
  assert.deepEqual(m.calculator.earlierSums.map(({ sum, answer }) => [sum, answer]), [['2 + 2', '4'], ['1 ÷ 3', '0.3333333333']]);
  const next = m.fresh();
  assert.equal(next.earlierSums.length, 2);
  next.press('6'); next.press('×'); next.reuse(next.earlierSums[1]);
  assert.equal(next.sumLine, '6 × 0.3333333333');
  assert.equal(next.answer.number.digits, '2', 'exactly a third');
  next.press('=');
  assert.equal(next.earlierSums.length, 2, 'the one standing there is not among the earlier ones');
  next.reuse(next.earlierSums[0]);
  assert.equal(next.answer.number.digits, '4', 'after an answer it starts a new sum');
  next.clearHistory();
  assert.equal(m.fresh().hasHistory, false);
});

test('a history that went wrong is no history', () => {
  for (const stored of ['', 'x', '{}', '[null]', '[{}]', '[{"sum":"1","answer":"1","n":"1","d":"0"}]', '[{"sum":"1","answer":"1","n":"a","d":"1"}]']) {
    assert.equal(model({ settings: { 'calculator.history': stored } }).calculator.hasHistory, false, stored);
  }
  const m = model();
  for (let i = 0; i < 50; i++) m.press(`${i}+1=`);
  assert.equal(JSON.parse(m.env.values.get(m.HISTORY_KEY)).length, 30);
});

// ---------------------------------------------------------------------------
// Words and keys together

test('words are answered at once, and go on from what is there', async () => {
  const { calculator, press, display } = model();
  void calculator.say("what's 18 percent of 64");
  assert.deepEqual(display(), ['18% × 64 =', '11.52'], 'before anything is awaited');
  void calculator.say('times 2');
  assert.deepEqual(display(), ['11.52 × 2 =', '23.04']);
  void calculator.say('half of that');
  assert.deepEqual(display(), ['0.5 × 23.04 =', '11.52']);
  void calculator.say('100 plus 1');
  assert.deepEqual(display(), ['100 + 1 =', '101'], 'a whole sum starts over');
  assert.deepEqual(press('<5'), ['100 + 5', '105'], 'and the keys can correct it');
});

test('a sum begun with keys is finished by voice, and the other way round', async () => {
  const { calculator, press, display } = model();
  press('45×');
  void calculator.say('twelve');
  assert.deepEqual(display(), ['45 × 12 =', '540']);
  void calculator.say('100 minus');
  assert.deepEqual(display(), ['100 −', '100']);
  assert.deepEqual(press('1='), ['100 − 1 =', '99']);
  press('C10×');
  void calculator.say('2 plus 3');
  assert.deepEqual(display(), ['10 × (2 + 3) =', '50']);
  void calculator.say('clear');
  assert.deepEqual(display(), ['', '0']);
  assert.deepEqual(await calculator.say('times 2'), { ok: false, text: "Didn't understand" }, 'nothing to go on from');
});

test('units and percentages answer the question as it was put', () => {
  const { calculator, press, display } = model();
  void calculator.say('5 feet in cm');
  assert.deepEqual(display(), ['5 feet in cm', '152.4 cm']);
  assert.deepEqual(press('×2'), ['152.4 × 2', '304.8']);
  void calculator.say('70 kg to pounds');
  assert.deepEqual(display(), ['70 kg to pounds', '154.3236 lb']);
  assert.deepEqual(press('<'), ['', '0']);
});

test('a question it cannot read leaves the sum alone', async () => {
  const { calculator, press, display } = model();
  press('45×12');
  const reply = calculator.say('hello there');
  assert.deepEqual(display(), ['hello there', 'Working on it']);
  assert.deepEqual(await reply, { ok: false, text: "Didn't understand" });
  assert.deepEqual(display(), ['hello there', "Didn't understand"]);
  assert.deepEqual(press('<'), ['45 × 12', '540'], 'backspace only puts the message away');
  await calculator.say('hello there');
  assert.deepEqual(press('3'), ['45 × 123', '5,535']);
  await calculator.say('never mind');
  assert.deepEqual(display(), ['45 × 123', '5,535']);
});

test('a late answer never lands on another sum', async () => {
  const waiting = [], SUM = { text: '1000 * 1.05^3', reading: null, isSum: true };
  const { calculator, press, display } = model({ answer: () => new Promise((resolve) => waiting.push(resolve)) });
  let renders = 0;
  calculator.onChanged = () => { renders++; };
  const slow = calculator.say('a thousand at five percent for three years');
  press('7');
  waiting[0](SUM);
  await slow;
  assert.deepEqual([display(), renders], [['', '7'], 0]);
  const quick = calculator.say('a thousand at five percent for three years');
  waiting[1](SUM);
  assert.deepEqual(await quick, { ok: true, text: '1,000 × 1.05³ → 1,157.625' });
  assert.deepEqual([display(), renders], [['1,000 × 1.05³ =', '1,157.625'], 1], 'how it was understood shows');
});

test('a question is one of its own, whatever was left unfinished', async () => {
  const { calculator, press, display } = model();
  press('45×');
  void calculator.say('what is 15 percent of 240');
  assert.deepEqual(display(), ['15% × 240 =', '36']);
  void calculator.say("what's half of that");
  assert.deepEqual(display(), ['0.5 × 36 =', '18'], 'but it can be about the answer');
});

test('an answer in words is never taken for a sum', async () => {
  const answers = { 'how many times does 7 appear in pi': { text: '970 times', reading: '', isSum: false }, 'sine of 30': { text: '0.5', reading: 'sin(30) → 0.5', isSum: true } };
  const { calculator, display } = model({ answer: async (question) => answers[question] });
  await calculator.say('how many times does 7 appear in pi');
  assert.deepEqual(display(), ['how many times does 7 appear in pi', '970 times']);
  await calculator.say('2 plus 2');
  assert.deepEqual(display(), ['2 + 2 =', '4']);
  await calculator.say('sine of 30');
  await calculator.say('times 4');
  assert.deepEqual(display(), ['0.5 × 4 =', '2'], 'a number can be gone on from');
});

test('a sum longer than the calculator holds is refused, however it comes', async () => {
  const long = Array.from({ length: 40 }, () => '9').join(' + ');
  const { calculator, press, display } = model({ answer: async () => ({ text: long, reading: null, isSum: true }) });
  press('45×');
  assert.deepEqual(await calculator.say(long), { ok: false, text: "Didn't understand" });
  assert.deepEqual(await calculator.say('forty nines'), { ok: false, text: "Didn't understand" }, 'from a model');
  assert.deepEqual(press('<'), ['45 ×', '45'], 'the sum there is unharmed');
  press('C');
  for (let i = 0; i < 40; i++) await calculator.say(i % 2 ? 'nine' : 'plus nine plus');
  assert.ok(calculator.sum.length <= 60, 'nor does it grow bit by bit');
});

test('an answer that fails to come says so', async () => {
  const { calculator, display } = model({ answer: async () => { throw new Error('offline'); } });
  await calculator.say('something else');
  assert.deepEqual(display(), ['something else', "Didn't understand"]);
});

// ---------------------------------------------------------------------------
// The window: every way of putting something in

function opened({ settings = {} } = {}) {
  const transcripts = new Set(), microphone = [];
  const voiceControlBridge = {
    onTranscript: (listener) => { transcripts.add(listener); return () => transcripts.delete(listener); },
    onStatus: () => () => {}, onSpeechEnd: () => () => {}, cancelPushToTalk() {},
  };
  const env = shellEnv({ settings, native: { 'native/voice-control': { voiceControlBridge } }, globals: { isIOS: true } });
  env.shell.config.prepareVoiceCapture = async () => true;
  env.shell.config.actions = { ...env.shell.config.actions, startVoiceCapture: () => { microphone.push('on'); }, stopVoiceCapture: () => { microphone.push('off'); } };
  const { createCalculatorAppWindow } = env.load('apps/calculator/calculator-app');
  const { noopLayerActions } = env.load('ui/layers');
  const frames = [];
  let closed = false;
  const app = createCalculatorAppWindow({ actions: { ...noopLayerActions }, submitFrame: async (planes) => { frames.push(planes); },
    setSurfaceVisible() {}, removeSurface() {}, onClosed: () => { closed = true; } });
  env.shell.registerWindow(app.window);
  env.shell.focusWindow('calculator');
  const layer = app.stack.top;
  const from = (source) => async (...types) => { for (const type of types) await env.shell.receiveInput(env.makeInputEvent({ type, source })); };
  const { numberLine } = env.load('apps/calculator/sum');
  const answer = () => { const shown = layer.model.answer; return shown?.kind === 'words' ? shown.text : shown && numberLine(shown.number) + shown.unit; };
  /** The way from the lit key to another, in swipes. */
  const KEYS = ['789÷<', '456×%', '123−(', 'C0.+='];
  const place = (key) => { const row = KEYS.findIndex((keys) => keys.includes(key)); return [row, KEYS[row].indexOf(key)]; };
  return { env, app, layer, frames, microphone, place, answer, arms: from('right-arm'), watch: from('watch'), ring: from('ring'),
    lit: () => layer.lit, key: () => KEYS[layer.row][layer.column], isClosed: () => closed,
    hear: (text) => { for (const listener of [...transcripts]) listener({ text, isFinal: true }); } };
}

/** Enter keys one by one; returns how many inputs it took. */
async function enter(c, keys, way) {
  let inputs = 0;
  const send = async (from, type) => { await from(type); inputs++; };
  const shortest = (from, to, count) => { const down = (to - from + count) % count; return down <= count - down ? ['scroll-down', down] : ['scroll-up', count - down]; };
  for (const key of keys) {
    const [row, column] = c.place(key);
    if (way === 'swipes') {
      while (c.layer.row !== row) await send(c.watch, c.layer.row < row ? 'swipe-down' : 'swipe-up');
      while (c.layer.column !== column) await send(c.watch, c.layer.column < column ? 'swipe-right' : 'swipe-left');
      if (c.lit() === 'nothing') { await send(c.watch, 'swipe-up'); await send(c.watch, 'swipe-down'); }
      await send(c.watch, 'click');
    } else if (way === 'crown') {
      const [type, steps] = shortest(c.layer.row * 5 + c.layer.column, row * 5 + column, 20);
      for (let i = 0; i < steps; i++) await send(c.watch, type);
      await send(c.watch, 'click');
    } else {
      const [type, steps] = shortest(c.layer.row, row, 4);
      if (c.lit() === 'nothing' && steps === 0) { await send(c.arms, 'scroll-down'); await send(c.arms, 'scroll-up'); }
      for (let i = 0; i < steps; i++) await send(c.arms, type);
      await send(c.arms, 'click');
      const [across, columns] = shortest(c.layer.column, column, 5);
      for (let i = 0; i < columns; i++) await send(c.arms, across);
      await send(c.arms, 'click');
    }
  }
  return inputs;
}

test('any sum can be entered with four ways, with the crown, and with up, down and tap', async (t) => {
  for (const way of ['swipes', 'crown', 'arms']) {
    for (const [keys, answer] of [['45×12+9', '549'], ['64×18%', '11.52'], ['200+15%', '230'], ['3.5×12', '42'], ['1250÷4', '312.5']]) {
      const c = opened();
      const inputs = await enter(c, keys, way);
      assert.equal(c.answer(), answer, `${keys} by ${way}`);
      assert.ok(inputs <= keys.length * 6, `${keys} by ${way}: ${inputs}`);
      t.diagnostic(`${keys} by ${way}: ${inputs} inputs`);
    }
  }
});

test('holding speaks, whatever is lit, and the answer is there on letting go', async () => {
  for (const before of [[], ['swipe-up'], ['swipe-up', 'click']]) {
    const c = opened();
    await c.watch(...before);
    await c.arms('long-press'); await settle();
    assert.deepEqual(c.microphone, ['on'], before.join());
    c.hear('18 percent of 64');
    await c.arms('long-press-release'); await settle(1300);
    assert.equal(c.answer(), '11.52');
    assert.equal(c.lit(), 'nothing');
    assert.equal(c.env.where(), 'calculator');
  }
});

test('a tap speaks while no key is lit, and a click presses the key once one is', async () => {
  const c = opened();
  await c.arms('click'); await settle();
  assert.deepEqual(c.microphone, ['on']);
  c.hear('45 times 12');
  await settle(1600);
  await c.arms('click'); await settle(1300);
  assert.equal(c.answer(), '540');
  await c.watch('swipe-up');
  assert.deepEqual([c.lit(), c.key()], ['key', '8']);
  await c.watch('click');
  assert.equal(c.answer(), '8');
  assert.deepEqual(c.microphone, ['on', 'off']);
});

test('hand tilts move like swipes, right included', async () => {
  const c = opened();
  assert.deepEqual(['left', 'right', 'up', 'down'].map((way) => c.env.shell.tiltInput(way)), ['swipe-left', 'tilt-right', 'swipe-up', 'swipe-down']);
  await c.watch('swipe-left');
  const [row, column] = [c.layer.row, c.layer.column];
  await c.env.shell.receiveInput(c.env.makeInputEvent({ type: 'swipe-right', source: 'watch', tilted: true }));
  assert.deepEqual([c.layer.row, c.layer.column], [row, column + 1]);
});

test('left of the keys are the earlier sums, and left of them the way out', async () => {
  const c = opened();
  c.app.window.receiveTextInput('2+2'); c.app.window.receiveTextInput('10/4'); c.app.window.receiveTextInput('6*7');
  await c.watch('swipe-left', 'swipe-left');
  assert.equal(c.lit(), 'history');
  await c.watch('swipe-down', 'swipe-down', 'swipe-down');
  await c.watch('click');
  assert.deepEqual([c.answer(), c.lit(), c.key()], ['4', 'key', '4']);
  await c.watch('swipe-left', 'swipe-right');
  assert.equal(c.lit(), 'key');
  await c.watch('swipe-left', 'double-click');
  assert.equal(c.lit(), 'key', 'back only leaves the earlier sums');
  await c.watch('swipe-left', 'swipe-left');
  assert.equal(c.env.where(), 'switcher:calculator');
});

test('with nothing earlier, left of the keys is the way out', async () => {
  const c = opened();
  await c.watch('swipe-left', 'swipe-left');
  assert.equal(c.env.where(), 'switcher:calculator');
});

test('the edges of the keypad hold', async () => {
  const c = opened();
  await c.watch(...Array(9).fill('swipe-up'), ...Array(9).fill('swipe-right'));
  assert.equal(c.key(), '<');
  await c.watch(...Array(9).fill('swipe-down'));
  assert.equal(c.key(), '=');
});

test('a double tap goes back a step: from the key to the rows, then out, the sum kept', async () => {
  const c = opened();
  await c.arms('scroll-down', 'click', 'click');
  assert.equal(c.answer(), '2');
  await c.arms('click');
  assert.equal(c.lit(), 'key');
  await c.arms('double-click');
  assert.equal(c.lit(), 'row');
  await settle(5);
  await c.ring('double-click');
  assert.equal(c.env.where(), 'switcher:calculator');
  c.env.shell.focusWindow('calculator');
  assert.deepEqual([c.answer(), c.lit()], ['2', 'row'], 'a sum half entered goes on');
});

test('coming back to a finished sum, it is ready to listen', async () => {
  const c = opened();
  await enter(c, '2+2=', 'swipes');
  assert.equal(c.lit(), 'key');
  await c.watch('double-click', 'click');
  assert.deepEqual([c.env.where(), c.lit(), c.answer()], ['calculator', 'nothing', '4']);
});

test('the menu has the earlier sums, and over it holding is the system menu', async () => {
  const c = opened();
  assert.equal(c.app.window.hasAppMenu(), false);
  c.app.window.receiveTextInput('2+2'); c.app.window.receiveTextInput('3+3');
  await c.arms('short-then-long-press');
  assert.equal(c.app.stack.top.title, 'Calculator');
  assert.equal(c.app.window.longPressVoice(), null);
  assert.equal(c.app.window.claimsLongPress(), false);
  await c.arms('click');
  assert.equal(c.lit(), 'history');
  await c.arms('click');
  assert.equal(c.answer(), '4');
  await c.arms('short-then-long-press', 'scroll-down', 'click');
  assert.equal(c.app.window.hasAppMenu(), false);
});

test('a touch on the phone presses what is there', async () => {
  const c = opened();
  c.app.window.receiveTextInput('2+2'); c.app.window.receiveTextInput('3+3');
  const { width, height } = c.app.window.layoutSize();
  assert.equal(await c.app.window.hitTest(width - 12, height - 12), true);
  await c.app.window.hitTest(Math.round(width * 0.42 + width * 0.58 * 0.3), Math.round(height * 0.36 + height * 0.64 * 0.1));
  assert.equal(c.answer(), '8');
  await c.app.window.hitTest(30, Math.round(height * 0.4));
  assert.equal(c.answer(), '6', 'the latest earlier sum');
  assert.equal(await c.app.window.hitTest(30, 5), true);
  assert.equal(c.env.shell.hasOverlay(), false);
});

test('the assistant gets the answer, and the glasses show it', async () => {
  const c = opened();
  const { toolRegistry } = c.env.load('assistant/tool-registry');
  const calculate = (args) => toolRegistry.registrations.get('app.calculator.calculate').handler(args);
  assert.deepEqual(await calculate({ problem: 'what is 15 percent of 240' }), { ok: true, content: '15% × 240 → 36' });
  assert.equal(c.answer(), '36');
  assert.deepEqual(await calculate({ problem: '5/0' }), { ok: false, error: "Can't divide by zero" });
  assert.equal((await calculate({ problem: ' ' })).ok, false);
  assert.equal((await calculate(null)).ok, false);
  c.app.window.close();
  assert.equal(toolRegistry.registrations.has('app.calculator.calculate'), false);
});

test('the assistant gets its own answer, whatever stands half entered on the keypad', async () => {
  const c = opened();
  const { toolRegistry } = c.env.load('assistant/tool-registry');
  const calculate = async (problem) => (await toolRegistry.registrations.get('app.calculator.calculate').handler({ problem })).content;
  const press = (keys) => { for (const key of keys) c.layer.model.press(key); };
  for (const [keys, problem, content] of [
    ['45×', '15 percent of 240', '15% × 240 → 36'], ['7+', '12 * 12', '12 × 12 → 144'], ['45×', '4! / 2!', '(4)!/2  →  12'], ['45×3', '-5 + 3', '−5 + 3 → −2'],
    ['45×', 'how many times does 7 appear in pi', '7 appears 970 times in the first 10,000 digits of pi.'], ['45×', '5 feet in cm', '5 feet in cm → 152.4 cm'],
  ]) {
    press(['C', ...keys]);
    assert.equal(await calculate(problem), content, `${problem} over ${keys}`);
  }
  assert.equal(await calculate('2 plus 2'), '2 + 2 → 4');
  assert.equal(await calculate('times 3'), '4 × 3 → 12', 'a finished answer can be gone on from');
  press('C45×3');
  void calculate('times 2'); await settle();
  assert.equal(c.answer(), 'Working on it', 'an unfinished one is not');
});

test('everything it can show fits, in every size of window', async (t) => {
  const c = opened();
  const { viewportWith, uniformEdges } = c.env.load('ui/viewport');
  const { GrayImage } = c.env.load('graphics/image');
  const drawText = GrayImage.prototype.drawText;
  let drawn = [];
  GrayImage.prototype.drawText = function (font, x, y, text, value) {
    drawn.push({ text, left: x, right: x + font.measureText(text), top: y, bottom: y + font.lineHeight });
    return drawText.call(this, font, x, y, text, value);
  };
  t.after(() => { GrayImage.prototype.drawText = drawText; });
  const texts = ['clear', '45 times 12', '123456789012 × 987.654321', '2^4000', '1/3', '5/0', 'where does 11 first appear in pi', '(1234.5 + 6789) * 12 / 7 - 15% + 99999 * 3.14159 - 12', '70 kg to pounds'];
  for (const [width, height] of [[576, 260], [576, 452], [640, 444], [540, 192], [476, 164]]) {
    c.app.stack.setBaseSize(viewportWith({ width, height }, uniformEdges('border')));
    for (const text of texts) {
      c.app.window.receiveTextInput(text); await settle();
      for (const lit of ['nothing', 'row', 'key', 'history']) {
        c.layer.lit = lit;
        drawn = [];
        c.layer.paint({ stack: c.app.stack });
        assert.ok(drawn.length >= 20, 'the keys at least');
        for (const { text: shown, left, right, top, bottom } of drawn) {
          assert.ok(left >= 0 && right <= width && top >= 0 && bottom <= height, `"${shown}" for "${text}" at ${width}x${height}: ${left}-${right}, ${top}-${bottom}`);
        }
      }
    }
  }
});

test('closing it takes its tool away and keeps the sum', () => {
  const c = opened();
  c.app.window.receiveTextInput('2+2');
  c.app.window.close();
  assert.equal(c.isClosed(), true);
  assert.equal(c.answer(), '4');
});
