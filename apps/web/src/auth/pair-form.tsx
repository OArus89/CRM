import { plural, ru } from '@motoservice/i18n';
import { canonicalCode, DEVICE_NAME_MAX_LENGTH, PAIRING_CODE_GROUPS } from '@motoservice/domain';
import { Alert, Button, Field, Input } from '@motoservice/ui';
import { useMutation } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { isRefusal, ServerUnreachableError } from '../api/client.ts';
import { pairThisPc } from '../api/devices.ts';
import { typedCode } from '../setup/typed-code.ts';
import { minutesToWait } from './sign-in-form.tsx';

/**
 * Pairs this PC with the code the owner shows (architecture §7.3). Only the server's yes pairs it:
 * each refusal, and a lost connection, says what happened, and what was typed stays.
 */
export function PairForm({ onPaired }: { readonly onPaired: () => void }) {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [mistakes, setMistakes] = useState<{ code?: string; name?: string }>({});
  const codeField = useRef<HTMLInputElement>(null);
  const pairing = useMutation({
    mutationFn: pairThisPc,
    onSuccess: onPaired,
    onError: (error) => {
      if (isRefusal(error, 'INVALID_PAIRING_CODE') || isRefusal(error, 'WRONG_DEVICE_KIND')) {
        codeField.current?.select();
      }
    },
  });
  const text = ru.app.auth.pair;

  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        const found = {
          code:
            canonicalCode(code, PAIRING_CODE_GROUPS) === undefined ? text.incomplete : undefined,
          name: name.trim() === '' ? ru.app.form.required : undefined,
        };
        setMistakes(found);
        if (found.code !== undefined || found.name !== undefined || pairing.isPending) return;
        pairing.mutate({ code, name: name.trim() });
      }}
    >
      <Field label={text.code} hint={text.codeHint} error={mistakes.code}>
        {(control) => (
          <Input
            {...control}
            ref={codeField}
            name="pairing-code"
            value={code}
            onChange={(event) => setCode(typedCode(event.target.value, PAIRING_CODE_GROUPS))}
            autoFocus
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            className="font-mono text-lg tracking-widest"
          />
        )}
      </Field>
      <Field label={text.name} hint={text.nameHint} error={mistakes.name}>
        {(control) => (
          <Input
            {...control}
            name="device-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            autoComplete="off"
            maxLength={DEVICE_NAME_MAX_LENGTH}
          />
        )}
      </Field>
      {pairing.error !== null && <Alert variant="destructive">{pairFailure(pairing.error)}</Alert>}
      <Button type="submit" className="w-full" disabled={pairing.isPending}>
        {pairing.isPending ? text.submitting : text.submit}
      </Button>
    </form>
  );
}

function pairFailure(error: Error): string {
  const text = ru.app.auth.pair;
  if (error instanceof ServerUnreachableError) return text.unreachable;
  if (isRefusal(error, 'INVALID_PAIRING_CODE')) return text.invalid;
  if (isRefusal(error, 'WRONG_DEVICE_KIND')) return text.wrongKind;
  if (isRefusal(error, 'RATE_LIMITED')) {
    return plural(minutesToWait(error.retryAfterSeconds), text.rateLimited);
  }
  return text.failed;
}
