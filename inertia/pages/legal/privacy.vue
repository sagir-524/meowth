<script setup lang="ts">
/**
 * The privacy page. Every statement here has to be true of the code: change the
 * text, and the date in "app/services/system/legal.ts", with what it describes.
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
    fileMb: number
    filesPerEntry: number
    householdStorageMb: number
    invitationDays: number
    confirmHours: number
    resetHours: number
  }
}>()

const contents = [
  { id: 'who', title: 'Who runs Meowth' },
  { id: 'short', title: 'In short' },
  { id: 'stored', title: 'What is stored' },
  { id: 'household', title: 'What your household sees' },
  { id: 'files', title: 'Attached files' },
  { id: 'notifications', title: 'Notifications' },
  { id: 'email', title: 'Emails' },
  { id: 'cookies', title: 'Cookies' },
  { id: 'logs', title: 'Logs' },
  { id: 'others', title: 'Who else gets data' },
  { id: 'kept', title: 'How long it is kept' },
  { id: 'leaving', title: 'Leaving a household' },
  { id: 'deleting', title: 'Deleting' },
  { id: 'asking', title: 'Your requests' },
  { id: 'safety', title: 'Safety' },
  { id: 'changes', title: 'Changes' },
]
</script>

<template>
  <Head title="Privacy" />
  <LegalDocument title="Privacy" :changed-on="changedOn" :contents="contents">
    <section aria-labelledby="who">
      <h2 id="who">Who runs Meowth</h2>
      <p>
        Meowth is an app for the budget of a household. This installation is run by
        <Gap :detail="details.operatorName" />, in <Gap :detail="details.country" />. You can write
        to <Gap :detail="details.contactAddress" />. Below, "we" means them.
      </p>
    </section>

    <section aria-labelledby="short">
      <h2 id="short">In short</h2>
      <ul>
        <li>
          Meowth keeps what you put into it, so that it can show it to you and your household.
        </li>
        <li>
          It is not connected to any bank, card or mobile wallet. You type in all amounts yourself.
        </li>
        <li>There is no advertising in it, and no tracking or analytics scripts.</li>
        <li>Members of your household see some of what you enter. See below which parts.</li>
        <li>
          It is not end-to-end encrypted: whoever runs the server is technically able to read what
          is stored.
        </li>
      </ul>
    </section>

    <section aria-labelledby="stored">
      <h2 id="stored">What is stored</h2>
      <h3>About you</h3>
      <ul>
        <li>Your name and email address, and when you confirmed the address.</li>
        <li>
          Your password, only as a hash: a scrambled form from which it cannot be read back. We
          cannot tell you what it is.
        </li>
      </ul>
      <h3>About your money</h3>
      <ul>
        <li>
          Households, and who belongs to them. Accounts, with their names, types and opening
          balances, and for cards the limit and the statement and due days.
        </li>
        <li>
          Entries: amount, date, category, accounts, note, who entered it and who it was for.
          Categories, limits, your savings target, scheduled costs and loans, with the name of the
          other person as you type it and who the loan is shared with.
        </li>
        <li>Notifications, which hold copies of names and amounts.</li>
        <li>The files you attach.</li>
      </ul>
      <p>
        Meowth has no fields for bank passwords, card numbers or bank account numbers. Please do not
        type them into names or notes.
      </p>
      <h3>About signing in and inviting</h3>
      <ul>
        <li>Your sessions, and the "Remember me" sign-ins of your devices.</li>
        <li>For links that we mail you, only a hash of the secret in them.</li>
        <li>
          For invitations, the email address that was invited, who invited it and the answer. That
          is also so for people who never register.
        </li>
        <li>
          For each browser where you turn notifications on, its address at the push service and the
          keys to send to it.
        </li>
        <li>
          Your IP address, and for some actions your email address, to limit how often something can
          be tried, such as signing in. These counts are kept for at most 7 days.
        </li>
      </ul>
      <p>Where it is stored: <Gap :detail="details.serverLocation" />.</p>
    </section>

    <section aria-labelledby="household">
      <h2 id="household">What your household sees</h2>
      <p>
        Your accounts, savings target and "Safe to spend" are yours. The rest belongs to a
        household.
      </p>
      <h3>Every member of a household sees</h3>
      <ul>
        <li>The names and email addresses of the members, and who the owner is.</li>
        <li>
          That a member has an account they have not shared, but not its name or type. It shows as
          "Private account" with the member's name, on entries, loans and scheduled costs that use
          it, and as a place to transfer money to.
        </li>
        <li>
          All expenses of the household, also personal ones, with amount, date, category, whose
          account paid, note, attached files, who entered them and who they were for.
        </li>
        <li>Categories, limits, scheduled costs, reports and who paid how much.</li>
        <li>Alerts about limits and scheduled costs.</li>
      </ul>
      <h3>Private unless you share it</h3>
      <ul>
        <li>
          The names and types of your accounts. A member sees them once you let them see the
          balance, record entries on the account or change it, in that household only.
        </li>
        <li>
          Balances, card debt, income, transfers and loans on your accounts. You can let another
          member see them, account by account. A transfer or loan is also seen by those who can see
          the other account in it, and an entry or loan by whoever recorded it.
        </li>
        <li>
          A loan can also be shared, with members you choose or with everyone, including people who
          join later. Those see all of it, also its repayments, notes and files and whose accounts
          it used, and can record repayments. Whoever added it can let them change it and who it is
          shared with. Those who see a loan are notified when a repayment is recorded.
        </li>
        <li>
          Whoever added a loan can share it, also when another member's account is used in it. The
          owner of the account it was made from can change it and who it is shared with, too.
        </li>
        <li>
          Whoever may see an account's balance also sees what you did with it in your other
          households, but only the date, direction and amount, and the name of that household if
          they belong to it too.
        </li>
        <li>
          Card payment reminders go to those who can see the card's balance. Your savings target and
          "Safe to spend" are shown to you only.
        </li>
      </ul>
      <p>
        You can also let another member record entries on your account, or change the account. The
        owner of a household also sees whom they invited and, roughly, how full its file space is.
        Someone you invite sees the name of the household and the email address of whoever invited
        them.
      </p>
    </section>

    <section aria-labelledby="files">
      <h2 id="files">Attached files</h2>
      <ul>
        <li>
          Photos and documents (PDF, Word, Excel, PowerPoint), up to {{ limits.fileMb }} MB each and
          {{ limits.filesPerEntry }} for an entry. All files of a household can take up to
          {{ limits.householdStorageMb }} MB.
        </li>
        <li>
          Only signed-in people who can see the entry can open them, and only through the app.
        </li>
        <li>
          Files are kept as you send them, including hidden details inside them, such as where and
          when a photo was taken. Remove those first if you do not want to share them.
        </li>
        <li>
          Deleting an entry or a file in the app removes the file. If that fails, it can stay on the
          server until we clean it up, where nobody can open it through the app.
        </li>
      </ul>
    </section>

    <section aria-labelledby="notifications">
      <h2 id="notifications">Notifications</h2>
      <p>
        Alerts and reminders show in the app. If you turn on notifications in a browser, they are
        also sent to it through the push service of the browser's maker, such as Google, Mozilla,
        Apple or Microsoft. The text is encrypted for your device, so the push service cannot read
        it. It can see that a message was sent to your device, when, and roughly how large it is.
      </p>
      <p>
        A notification can show amounts and names on a locked screen. Your device settings decide
        that. Logging out, or turning notifications off, stops them for that browser.
      </p>
    </section>

    <section aria-labelledby="email">
      <h2 id="email">Emails</h2>
      <p>
        We send only three kinds of email: to confirm your address, to set a new password, and to
        invite someone to a household. Links to confirm work for {{ limits.confirmHours }} hours, to
        set a password for {{ limits.resetHours }} hour, and an invitation can be answered for
        {{ limits.invitationDays }} days.
      </p>
      <p>
        Emails are sent through OneSignal, an outside company. It receives the address and the whole
        mail, including its link and, in an invitation, the address of the person who invites. It
        keeps a list of the addresses it has sent to, including invited people who never register.
        We ask it not to track clicks on links. Opening of mails:
        <Gap :detail="details.emailTracking" />.
      </p>
    </section>

    <section aria-labelledby="cookies">
      <h2 id="cookies">Cookies and storage in your browser</h2>
      <p>
        Meowth uses only its own cookies, which it needs to work or to remember your choices. None
        are for tracking or advertising.
      </p>
      <ul>
        <li>
          <code>adonis-session</code>: keeps you signed in and protects forms. It ends after 2 hours
          without use.
        </li>
        <li>
          <code>XSRF-TOKEN</code>: stops other sites from sending forms in your name. It lasts 2
          hours.
        </li>
        <li>
          <code>remember_web</code>: only if you choose "Remember me". It lasts 30 days from its
          last use.
        </li>
        <li><code>app_theme</code>: only if you pick light, dark or system. It lasts one year.</li>
        <li>
          <code>push_device</code>: only if you turn notifications on. It lasts 400 days from your
          last sign-in, and goes when you log out or turn them off.
        </li>
      </ul>
      <p>
        The app also uses your browser's page history and session storage to move between pages. On
        a shared computer, log out and close the browser.
      </p>
    </section>

    <section aria-labelledby="logs">
      <h2 id="logs">Logs</h2>
      <p>
        For requests to the app, the server logs the time, the kind of request, the page or action
        without any search text, whether it worked, how long it took, a request number and, if you
        are signed in, the number of your login. When something fails, the error that is logged can
        contain some of what was being saved.
      </p>
      <p>
        The web server in front of the app: <Gap :detail="details.webServerLogs" />. Logs are kept
        for: <Gap :detail="details.logRetention" />.
      </p>
    </section>

    <section aria-labelledby="others">
      <h2 id="others">Who else gets data</h2>
      <ul>
        <li>The members of your households, as described above.</li>
        <li>OneSignal, for emails.</li>
        <li>The push services of browsers, for notifications, encrypted.</li>
        <li>
          Those whose computers and storage the service runs on:
          <Gap :detail="details.serverLocation" />.
        </li>
        <li>Among those who run the service: <Gap :detail="details.staffAccess" />.</li>
        <li>Anything else: <Gap :detail="details.sharing" />.</li>
      </ul>
    </section>

    <section aria-labelledby="kept">
      <h2 id="kept">How long it is kept</h2>
      <p>
        Your login and your records are kept until they are deleted, by you or by someone in the
        household who may do so. Sessions, sign-ins, links and counts end as described above.
        Backups:
        <Gap :detail="details.backups" />. Deleting something does not change backups that were
        already made, or emails that were already sent.
      </p>
    </section>

    <section aria-labelledby="leaving">
      <h2 id="leaving">Leaving a household, or being removed</h2>
      <p>
        You can leave a household, and its owner can remove you. The owner has to pass the household
        on to another member before leaving. Then you are a "former member":
      </p>
      <ul>
        <li>
          Your past expenses stay in the household's lists, limits and reports, with your name and
          "former member".
        </li>
        <li>
          Those who stay can no longer see income, transfers and loans on your accounts, unless they
          recorded them or can see another account in them, or a loan is shared with them.
        </li>
        <li>
          Loans are no longer shared with you by name, and that does not come back by itself. If you
          return, you see loans shared with everyone again. Loans that you shared stay shared.
        </li>
        <li>
          Your accounts leave with you, with the same balances. Nobody left in the household can
          choose or see them.
        </li>
        <li>
          The household cannot change or delete an entry that has your account on either side, or a
          loan with such an entry. A loan can still be repaid on other accounts, and who it is
          shared with can still be changed.
        </li>
        <li>
          Rights on accounts, given to you or by you in that household, end. They do not come back
          by themselves.
        </li>
        <li>
          Scheduled costs stay in the household. One that was set to your account has no account
          after that and counts in "Safe to spend" of the member who added it, one that was for you
          personally becomes the household's, and none of them count in your "Safe to spend" any
          more.
        </li>
        <li>
          Loans that you added and that no remaining member can see are hidden until you return. You
          are told of your open ones before you leave.
        </li>
        <li>You lose the household's notifications.</li>
        <li>To return, you need a new invitation.</li>
      </ul>
    </section>

    <section aria-labelledby="deleting">
      <h2 id="deleting">Deleting</h2>
      <h3>Your login</h3>
      <p>
        You can delete your login, with your password. If you own a household that has other
        members, pass it on first. Then:
      </p>
      <ul>
        <li>Households in which you are the only member are deleted, with everything in them.</li>
        <li>You leave the others, as described above.</li>
        <li>
          In those, and in households you had left before, entries that no current member can see
          and that only touch your accounts are deleted, with their files. So are those between you
          and someone who has deleted their login before. All others stay, including what you wrote
          in their notes and attached to them. A loan goes or stays with all its entries: if
          somebody who stays recorded one of them, or the loan is shared with somebody who stays,
          all of them stay. Scheduled costs stay.
        </li>
        <li>
          Your sessions, "Remember me" sign-ins, links, devices, savings target and notifications
          are deleted.
        </li>
        <li>
          Invitations that you answered lose your address. One that you did not answer keeps it, in
          the household that sent it, until that household is deleted. This is also so if it is too
          old or was cancelled. Otherwise, whoever sent it could see that you had an account.
        </li>
        <li>
          What is left of you is "Deleted person", without an email address or a usable password,
          and accounts without their names or opening balances. In notifications that others got
          about you, your name is replaced too, and your address removed. What people typed
          themselves, such as your name in a note, stays. Your address can be used to register
          again, as somebody new.
        </li>
        <li>
          We ask OneSignal to forget your address, again and again until it has, unless somebody
          uses it to register again before that. Until then we keep it for this, encrypted.
        </li>
      </ul>
      <h3>A household</h3>
      <p>
        Its owner can delete a household once no other member is left, by typing its name.
        Everything in it goes, files too. The balances of the owner's accounts change accordingly,
        and the app says so first. The balances of former members do not change.
      </p>
    </section>

    <section aria-labelledby="asking">
      <h2 id="asking">Your requests</h2>
      <p>
        To ask what is stored about you, to have something corrected or deleted, or if you were
        invited and want your address removed, write to <Gap :detail="details.contactAddress" />. We
        answer: <Gap :detail="details.answerTime" />.
      </p>
    </section>

    <section aria-labelledby="safety">
      <h2 id="safety">Safety</h2>
      <p>
        Passwords are stored as hashes, sign-in attempts are limited, and in the live service the
        sign-in cookies are only sent over an encrypted connection. Nothing on the internet is fully
        safe. Use a password that you use nowhere else.
      </p>
    </section>

    <section aria-labelledby="changes">
      <h2 id="changes">Changes to this page</h2>
      <p>
        The date at the top says when this page last changed.
        <Gap :detail="details.changeNotice" />. See also the
        <a :href="urlFor('legal.terms')">terms</a>.
      </p>
    </section>
  </LegalDocument>
</template>
