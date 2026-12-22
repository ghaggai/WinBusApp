import { parseTillReceipt } from '../src/utils/mpesaParser';

/* All names, numbers and codes below are made up. */
const at = { receivedAt: '2026-12-22T12:00:00' };

describe('Till SMS', () => {
  test('standard Till message', () => {
    const raw = 'SBL81A2B3C Confirmed.on 22/12/26 at 10:15 AM Ksh1,500.50 received from 254712345678 JANE WANJIKU. New Account balance is Ksh12,040.00.';
    expect(parseTillReceipt(raw, at)).toEqual({
      transactionCode: 'SBL81A2B3C',
      amount: 1500.5,
      customerIdentifier: 'JANE WANJIKU 254712345678',
      senderName: 'JANE WANJIKU',
      senderPhone: '254712345678',
      jumbeId: null,
      timestamp: '2026-12-22T10:15:00',
      rawMessage: raw,
    });
  });

  test('"You have received" wording with name then masked phone', () => {
    const r = parseTillReceipt('UCK4T7Q9ZX Confirmed. You have received Ksh250 from JOHN DOE 0712***678 on 22/12/26 at 12:05 PM. New business balance is Ksh900.00', { source: 'sms' });
    expect(r).toMatchObject({ transactionCode: 'UCK4T7Q9ZX', amount: 250, customerIdentifier: 'JOHN DOE 0712***678', timestamp: '2026-12-22T12:05:00' });
  });

  test('midnight, line breaks and non-breaking spaces', () => {
    const r = parseTillReceipt('UCK4T7Q9ZX Confirmed.\non 1/1/27 at 12:01\u202fAM\nKsh\u00a080.00 received from MARY A.');
    expect(r).toMatchObject({ amount: 80, timestamp: '2027-01-01T00:01:00' });
  });
});

describe('M-PESA Jumbe split notification', () => {
  test.each([['JD89'], ['NK_74']])('keeps the JumbeID %s', (id) => {
    const r = parseTillReceipt(`UCL9M2N4PQ Confirmed. Ksh2,000.00 received from ${id} on 22/12/26 at 3:40 PM. WINBUS Till 123456.`, { source: 'sms' });
    expect(r).toMatchObject({ transactionCode: 'UCL9M2N4PQ', amount: 2000, customerIdentifier: id, timestamp: '2026-12-22T15:40:00' });
  });

  test('uses the arrival time when the text has no date', () => {
    expect(parseTillReceipt('UCL9M2N4PQ Confirmed. Ksh20 received from JD89.', at)!.timestamp).toBe(at.receivedAt);
  });
});

describe('M-Pesa Business app notification', () => {
  test('freer wording', () => {
    const r = parseTillReceipt('Payment received\nKES 750.00 received from PETER OTIENO. Ref UCM1K8L2RT', { source: 'app', ...at });
    expect(r).toMatchObject({ transactionCode: 'UCM1K8L2RT', amount: 750, customerIdentifier: 'PETER OTIENO' });
  });

  test('takes the payment, not the balance', () => {
    const r = parseTillReceipt('Money received. Balance: KES 9,000. You received KES 100 from ANN. UCM1K8L2RT', { source: 'app' });
    expect(r!.amount).toBe(100);
  });

  test('without a transaction code it cannot be recorded safely', () => {
    expect(parseTillReceipt('You have received KES 750 from PETER OTIENO', { source: 'app' })).toBeNull();
  });
});

describe('Zunkuft Enterprises formats', () => {
  const till = { senderName: 'JOHN KAMAU', senderPhone: '254712345678', jumbeId: null };
  test.each([
    ['Jumbe with account', 'UCM0TEST06 Confirmed. Ksh10.00 received from JK78 for account 123456 - ZUNKUFT ENTERPRISES on 22/12/26 at 3:39 PM.', 10, { jumbeId: 'JK78', senderName: null, senderPhone: null, timestamp: '2026-12-22T15:39:00' }],
    ['Jumbe without account', 'UCM0TEST02 Confirmed. Ksh10.00 received from JD89.', 10, { jumbeId: 'JD89' }],
    ['Till with balance', 'UCM0TEST03 Confirmed. on 22/12/26 at 3:38 PM Ksh10.00 received from JOHN KAMAU 254712345678. New Account balance is Ksh15,410.00. Transaction cost, Ksh0.00.', 10, { ...till, timestamp: '2026-12-22T15:38:00' }],
    ['Till with account', 'UCM0TEST04 Confirmed. on 22/12/26 at 3:38 PM Ksh10.00 received from 254712345678 JOHN KAMAU for account 123456 - ZUNKUFT ENTERPRISES. New Utility balance is Ksh15,410.00.', 10, till],
  ])('%s', (_name, text, amount, extra) => {
    expect(parseTillReceipt(text, { source: 'sms' })).toMatchObject({ transactionCode: text.slice(0, 10), amount, ...extra });
  });

  test.each([
    'Payment received. You have received Ksh1,500.00 from JOHN KAMAU 0712345678. Transaction ID UCM0TEST05',
    'Payment Received\nUCM0TEST05 Confirmed. KES 1,500.00 from JOHN KAMAU has been received.',
  ])('Business app wording: %s', (text) => {
    expect(parseTillReceipt(text, { source: 'app' })).toMatchObject({ transactionCode: 'UCM0TEST05', amount: 1500 });
  });
});

describe('everything else is ignored', () => {
  test.each([
    ['personal money received', 'UCK4T7Q9ZX Confirmed.You have received Ksh500.00 from JOHN DOE 0712345678 on 22/12/26 at 9:00 AM  New M-PESA balance is Ksh900.00.'],
    ['money sent', 'UCK4T7Q9ZX Confirmed. Ksh500.00 sent to JOHN DOE 0712345678 on 22/12/26 at 9:00 AM. New M-PESA balance is Ksh0.00.'],
    ['payment to a till', 'UCK4T7Q9ZX Confirmed. Ksh500.00 paid to MAMA MBOGA. on 22/12/26 at 9:00 AM.'],
    ['paybill', 'UCK4T7Q9ZX Confirmed. Ksh500.00 sent to KPLC PREPAID for account 12345 on 22/12/26'],
    ['withdrawal', 'UCK4T7Q9ZX Confirmed.on 22/12/26 at 9:00 AMWithdraw Ksh500.00 from 12345 - AGENT'],
    ['airtime', 'UCK4T7Q9ZX confirmed.You bought Ksh50.00 of airtime on 22/12/26 at 9:00 AM.'],
    ['Fuliza', 'UCK4T7Q9ZX Confirmed. Fuliza M-PESA amount is Ksh 200.00.'],
    ['M-Shwari', 'UCK4T7Q9ZX Confirmed. Ksh500.00 received from M-Shwari on 22/12/26.'],
    ['KCB M-PESA', 'UCK4T7Q9ZX Confirmed. You have received Ksh500.00 from KCB M-PESA account.'],
    ['reversal', 'UCK4T7Q9ZX Confirmed. Reversal of transaction: Ksh500.00 received from JOHN DOE.'],
    ['zero', 'UCK4T7Q9ZX Confirmed. Ksh0.00 received from JD89.'],
    ['chat text', 'I have sent you Ksh500, code UCK4T7Q9ZX, received from me?'],
    ['empty', ''],
  ])('%s', (_name, text) => {
    expect(parseTillReceipt(text, { source: 'sms' })).toBeNull();
  });
});
