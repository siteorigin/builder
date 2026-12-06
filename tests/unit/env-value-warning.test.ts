import { describe, expect, it } from 'vitest';
import { envValueWarning } from '../../src/main/project/env-value-warning';

describe('a .env value that looks like one for development (#3203)', () => {
  it.each([
    'sk_test_51H8xYzAbCdEfGhIjKlMnOp',
    'pk_test_51H8xYzAbCdEfGhIjKlMnOp',
    'rk_test_51H8xYzAbCdEfGhIjKlMnOp',
    'whsec_test_AbCdEfGhIjKlMnOpQrSt',
    'SK_TEST_UPPER',
    'rzp_test_1DP5mmOlF5G5ag',
    'FLWSECK_TEST-abc123-X',
    'FLWPUBK_TEST-abc123-X',
    'Bearer sk_test_51H8xYz',
    'Authorization: Bearer sk_test_51Hq9Zx8Yw7'
  ])('takes %s for a test key', (value) => expect(envValueWarning(value)).toBe('test-key'));

  it.each([
    'https://api-m.sandbox.paypal.com',
    'sandbox-sq0idb-AbCdEf',
    'https://sandbox.plaid.com',
    'SANDBOX',
    'mode=sandbox',
    'https://api.sandbox_eu.example.com',
    '//api-m.sandbox.paypal.com/v2',
    'mode=sandbox_eu'
  ])('takes %s for a sandbox value', (value) => expect(envValueWarning(value)).toBe('sandbox'));

  it.each([
    'localhost',
    'http://localhost:5173',
    'https://LOCALHOST/api',
    'http://app.localhost:3000/hook',
    'postgres://user:p4ss@localhost:5432/shop',
    'redis://127.0.0.1:6379',
    '127.0.0.1',
    'http://127.1.2.3/',
    'http://0.0.0.0:8080',
    'http://[::1]:3000',
    '::1',
    'mysql://root@localhost.',
    'localhost:3000',
    'http://127.1',
    'http://[0:0:0:0:0:0:0:1]/',
    ' 0.0.0.0 ',
    'http://localhost:3000/a b',
    'localhost/api',
    '[::1]',
    'jdbc:postgresql://localhost:5432/shop',
    'host=localhost port=5432 dbname=shop user=shop password=dev',
    'Server=127.0.0.1;Database=shop;User Id=sa',
    'Data Source=localhost;Initial Catalog=shop'
  ])('takes %s for an address on this computer', (value) => expect(envValueWarning(value)).toBe('local'));

  it('says test key first when a value is more than one kind', () => {
    expect(envValueWarning('sk_test_abc@sandbox.localhost')).toBe('test-key');
    expect(envValueWarning('https://sandbox.localhost')).toBe('sandbox');
    expect(envValueWarning('sk_test_abc.sandbox.localhost')).toBe('test-key');
  });

  it.each([
    'sk_live_51H8xYzAbCdEfGhIjKlMnOp',
    'pk_live_51H8xYzAbCdEfGhIjKlMnOp',
    'whsec_AbCdEfGhIjKlMnOpQrSt',
    'mail-$ecret-77',
    'https://api.example.com',
    'https://notlocalhost.com',
    'https://localhost.example.com',
    'https://mylocalhost.dev',
    'https://sandboxes.example.com',
    'https://example.com/sandboxed',
    'postgres://user:p4ss@db.example.com:5432/shop',
    'http://10.0.0.5:8080',
    '1127.0.0.1',
    '127.0.0.1234',
    'ask_test_runner',
    'task_test_value',
    'dGVzdGluZy1zYW5kYm94LWxvY2FsaG9zdA==',
    '2001:db8::1',
    // An address is judged by where it goes: a path, a query or a user name that mentions one is not one.
    'https://example.org/docs/sk_test_example',
    'https://example.org/docs/localhost',
    'https://localhost:1@api.example.org/',
    'https://example.org/?mode=sandbox',
    'https://example.org/?next=http://localhost:3000',
    'http://127.999.2.3/',
    'sandboxed-value',
    'https://notsandbox.example.com',
    'sk_test_',
    // A secret that is all digits or hex is not an address, though a URL would read it as an IPv4 number.
    '00000000000000000000017700000001',
    '2130706433',
    'host=db.example.com port=5432',
    'Server=prod-sql.example.com;Database=shop',
    ''
  ])('takes %s for any other value', (value) => expect(envValueWarning(value)).toBeNull());
});
