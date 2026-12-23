"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { confirmEmailFailure, EMAIL_CONFIRMED_DESCRIPTION, EMAIL_CONFIRMED_TITLE, EMAIL_LINK_INCOMPLETE, EMAIL_TOKEN_PATTERN, type ConfirmEmailMessage } from '../../lib/email-confirmation';
import { Body, Button, ErrorAlert, PageTitle, SuccessAlert } from '@mairie360/lib-components/primitives';
import RecoveryLayout from '../RecoveryLayout';

type Props = { token?: string };

function ConfirmEmailCard({ token }: Props) {
  const validToken = Boolean(token && EMAIL_TOKEN_PATTERN.test(token));
  const [pending, setPending] = useState(false);
  const [complete, setComplete] = useState(false);
  const [failure, setFailure] = useState<ConfirmEmailMessage | null>(null);
  const submitting = useRef(false);
  const result = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Remove the one-time token from the address bar and the browser history.
    const url = new URL(window.location.href);
    if (url.searchParams.has("token")) {
      url.searchParams.delete("token");
      window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    }
  }, []);
  useLayoutEffect(() => {
    // The button that had the focus was disabled, and is gone after a final answer: the focus goes to the result,
    // in the commit that shows it.
    if (complete || failure) result.current?.focus();
  }, [complete, failure]);
  // Only on a click: the token works once, and mail scanners open the links of the e-mails.
  async function confirm() {
    if (submitting.current) return;
    submitting.current = true; setPending(true); setFailure(null);
    try {
      const response = await fetch("/api/auth/confirm-email", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }), credentials: "same-origin", cache: "no-store", referrerPolicy: "no-referrer",
      });
      const answer = await response.json();
      if (response.ok && answer?.success === true) setComplete(true);
      else setFailure(confirmEmailFailure(response.status, answer?.retryAfter));
    } catch { setFailure(confirmEmailFailure(502)); }
    finally { submitting.current = false; setPending(false); }
  }
  const shownFailure = validToken ? failure : EMAIL_LINK_INCOMPLETE;
  const canConfirm = validToken && !complete && (!failure || failure.retryable);
  return <RecoveryLayout>
    <PageTitle>Confirmer l’adresse e-mail</PageTitle>
    {canConfirm && <Body>Confirmez votre nouvelle adresse e-mail. Elle deviendra votre adresse de connexion à Mairie360.</Body>}
    {shownFailure && <ErrorAlert ref={result} tabIndex={-1} title={shownFailure.title} description={shownFailure.description} />}
    {complete && <SuccessAlert ref={result} tabIndex={-1} title={EMAIL_CONFIRMED_TITLE} description={EMAIL_CONFIRMED_DESCRIPTION} />}
    {canConfirm
      ? <Button label={pending ? "Confirmation…" : "Confirmer l’adresse"} loading={pending} onClick={confirm} fullWidth />
      : <Button label="Se connecter" href="/" fullWidth />}
  </RecoveryLayout>;
}

export default function ConfirmEmail({ token }: Props) {
  return <ConfirmEmailCard key={token ?? 'missing'} token={token} />;
}
