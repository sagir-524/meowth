<script setup lang="ts">
/**
 * The terms. Every statement about the app has to be true of the code: change
 * the text, and the date in "app/services/system/legal.ts", with what it describes.
 */
import { Head } from '@inertiajs/vue3'
import type { LegalDetails } from '#services/system/legal'
import LegalLayout from '~/layouts/legal.vue'
import LegalDocument from '~/components/legal/legal_document.vue'
import Gap from '~/components/legal/legal_gap.vue'
import { urlFor } from '~/client'

defineOptions({ layout: LegalLayout })

defineProps<{
  changedOn: string
  details: LegalDetails
  limits: {
    households: number
    accounts: number
    fileMb: number
    filesPerEntry: number
    householdStorageMb: number
  }
}>()

const contents = [
  { id: 'terms', title: 'These terms' },
  { id: 'service', title: 'What Meowth is' },
  { id: 'login', title: 'Your login' },
  { id: 'content', title: 'What you put in' },
  { id: 'household', title: 'Households' },
  { id: 'limits', title: 'Limits' },
  { id: 'availability', title: 'Availability' },
  { id: 'ending', title: 'Ending' },
  { id: 'changes', title: 'Changes' },
  { id: 'law', title: 'Liability and law' },
]
</script>

<template>
  <Head title="Terms" />
  <LegalDocument title="Terms" :changed-on="changedOn" :contents="contents">
    <section aria-labelledby="terms">
      <h2 id="terms">These terms</h2>
      <p>
        These are the rules for using this installation of Meowth, run by
        <Gap :detail="details.operatorName" />. By registering you accept them. How your data is
        handled is on the <a :href="urlFor('legal.privacy')">privacy page</a>. Questions go to
        <Gap :detail="details.contactAddress" />.
      </p>
    </section>

    <section aria-labelledby="service">
      <h2 id="service">What Meowth is, and is not</h2>
      <ul>
        <li>
          It is a tool to write down income, expenses, transfers and loans, to set limits and to be
          reminded of costs.
        </li>
        <li>
          It is not a bank or a payment service. It does not hold, move or pay money, and it has no
          connection to your bank, cards or wallets. Marking something as paid only records it.
        </li>
        <li>It gives no financial, tax or legal advice.</li>
        <li>
          Balances and figures such as "Safe to spend" are worked out from what was typed in. They
          can differ from what your bank says. Check what matters.
        </li>
        <li>
          Alerts and reminders can be late or not arrive. Do not rely on them alone to pay on time.
        </li>
      </ul>
      <p>Price: <Gap :detail="details.price" />.</p>
    </section>

    <section aria-labelledby="login">
      <h2 id="login">Your login</h2>
      <ul>
        <li>Register with your own email address, which you have to confirm.</li>
        <li>Use a password that you use nowhere else, and keep it to yourself.</li>
        <li>Do not share a login. To budget together, invite people to your household.</li>
        <li>
          If you think someone else got in, set a new password with "Forgot your password?" and tell
          us. That signs you out everywhere.
        </li>
        <li>Minimum age: <Gap :detail="details.minimumAge" />.</li>
      </ul>
    </section>

    <section aria-labelledby="content">
      <h2 id="content">What you put in</h2>
      <ul>
        <li>Put in only what you are allowed to use and share, and nothing unlawful or harmful.</li>
        <li>
          Entries, loans and files can be about other people. Take care of what you write and
          attach, as your household can see it as described on the privacy page.
        </li>
        <li>Do not put in bank passwords or card numbers.</li>
        <li>
          Do not try to get at the data of others, to get past the limits or to disturb the service.
        </li>
        <li>Ownership: <Gap :detail="details.contentRights" />.</li>
      </ul>
    </section>

    <section aria-labelledby="household">
      <h2 id="household">Households</h2>
      <p>
        Other members of your household see what the rules say: all expenses of the household and
        the names of accounts, and balances, income, transfers and loans only where the owner of the
        account shares them or where they recorded them. A loan is also seen by those it is shared
        with. The
        <a :href="urlFor('legal.privacy')">privacy page</a> has the details. Only invite people whom
        you trust with that. Only the owner of a household can invite.
      </p>
    </section>

    <section aria-labelledby="limits">
      <h2 id="limits">Limits</h2>
      <ul>
        <li>
          You can create up to {{ limits.households }} households. Joining others does not count.
        </li>
        <li>You can have up to {{ limits.accounts }} accounts, archived ones included.</li>
        <li>
          Files can be up to {{ limits.fileMb }} MB each and {{ limits.filesPerEntry }} for an
          entry. All files of a household can take up to {{ limits.householdStorageMb }} MB
          together. There is also a limit for the whole service, so files may be refused before
          yours is full.
        </li>
        <li>
          How often you can register, sign in, send invitations, ask for mails and send files is
          limited, to stop abuse.
        </li>
      </ul>
    </section>

    <section aria-labelledby="availability">
      <h2 id="availability">Availability</h2>
      <p>
        We do not promise that the service is always there, without faults, or that nothing is ever
        lost. It can change, and features can go. Meowth cannot yet download all your records, so
        keep your own copy of what you cannot afford to lose.
      </p>
    </section>

    <section aria-labelledby="ending">
      <h2 id="ending">Ending</h2>
      <p>
        You can stop using Meowth at any time, leave a household, and delete your login. What
        happens to your data then is on the <a :href="urlFor('legal.privacy')">privacy page</a>.
      </p>
      <p>Ending by us: <Gap :detail="details.closing" />.</p>
    </section>

    <section aria-labelledby="changes">
      <h2 id="changes">Changes to these terms</h2>
      <p>
        These terms can change. The date at the top says when they last did. Telling you:
        <Gap :detail="details.changeNotice" />.
      </p>
    </section>

    <section aria-labelledby="law">
      <h2 id="law">Liability and law</h2>
      <p>Liability: <Gap :detail="details.liability" />.</p>
      <p>Law and disputes: <Gap :detail="details.law" />.</p>
    </section>
  </LegalDocument>
</template>
