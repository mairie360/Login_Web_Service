#!/bin/sh
# MAIR-1512: the pending e-mail address changes of the confirm-email journeys, as the business API records them:
# `<token>/email_change_request` = `<user id>|<new address>` and `<user id>/email_change_token` = `<token>`, one hour.
set -eu

request() { # user id, new address, token
  for pair in "$3/email_change_request=$1|$2" "$1/email_change_token=$3"; do
    [ "$(redis-cli -h redis SET "${pair%%=*}" "${pair#*=}" EX 3600)" = OK ] || { echo "Redis refused the request of user $1"; exit 1; }
  done
}

# Fixed test tokens. Two accounts per journey: CI retries a failed one once, and a link works once.
request 12 agent-adresse@nouvelle.test 00000000-0000-4000-8000-000000000012
request 13 agent-adresse-bis@nouvelle.test 00000000-0000-4000-8000-000000000013
# Addresses another account (user 2 of init-test.sql) holds when the link is used.
request 14 perf-tester@mairie360.fr 00000000-0000-4000-8000-000000000014
request 15 perf-tester@mairie360.fr 00000000-0000-4000-8000-000000000015
