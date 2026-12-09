Section 08 holds the test that the rest of the analysis cannot be: what the frozen method must achieve on rebalances that did not exist when it was written down.

## Where it stands

As of {{fact:unseen.scored}}: **{{fact:unseen.pass}} pass, {{fact:unseen.cannot}} cannot reject yet, {{fact:unseen.pending}} pending**, of {{fact:unseen.total}} registered checks for rebalances from 1 December 2026. "Pass" means only not rejected. A check that cannot reject yet says so, and pending ones stay pending until their rebalance can be scored.

{{visual:unseenbar}}

## What was registered

The registration fixes the model, every test, every threshold, the full historical values each one comes from, and hashes of the code a verdict depends on. The model under test is method {{fact:method.version}}, pairing k=0, the documented rule. It is not to be changed in response to results on new rebalances, and no threshold is ever updated, including after a pass.

## The honest status of the registration

:::limit Registered in private
The registration states its own condition: it counts as a pre-registration only if it was committed and publicly pushed before 2026-12-01 00:00 UTC. The repository was private until this project was submitted, so this condition was not met. The commit that added the registration is signed, but its date is the author's own: it is not independent proof of when the test was written.
:::

One rebalance is limited evidence. The test continues monthly, and every result is recorded and reported, pass or fail.

{{cards:registration,limits}}
