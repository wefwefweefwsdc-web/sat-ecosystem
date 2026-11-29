import { Component } from '@angular/core';
import { LEGAL_STYLES } from './legal.styles';

/** Port of frontend/src/pages/PrivacyPage.tsx — `/privacy`. Copy is verbatim. */
@Component({
  selector: 'app-privacy-page',
  styles: [LEGAL_STYLES],
  template: `
    <div class="masthead">
      <div class="eyebrow">SAT Ecosystem</div>
      <h1>Privacy Policy</h1>
      <p class="dateline">
        Effective date: August 1, 2025 &nbsp;·&nbsp; Last updated: November 2, 2026
      </p>
    </div>

    <p>
      SAT Ecosystem ("we", "our", or "us") operates a digital SAT preparation platform available
      as a mobile app and web application. This Privacy Policy describes what information we
      collect, how we use it, and your rights regarding your data.
    </p>

    <section>
      <h2>1. Information We Collect</h2>
      <div>
        <p>
          <strong>Account information.</strong> When you register, we collect your name, email
          address, phone number, and a hashed password. Teachers and administrators may also provide
          organization or school details.
        </p>
        <p>
          <strong>Learning data.</strong> We collect your quiz answers, test attempt results,
          scores, time spent on modules, drill session data, and lesson completion records. This
          data is the core of the service — it lets us track your progress and adapt practice to
          your needs.
        </p>
        <p>
          <strong>Usage data.</strong> We automatically log which pages and features you access,
          device type, operating system version, and app version. We do not collect precise GPS
          location.
        </p>
        <p>
          <strong>Communications.</strong> If you contact us by email or in-app, we retain that
          correspondence to resolve your request.
        </p>
      </div>
    </section>

    <section>
      <h2>2. How We Use Your Information</h2>
      <div>
        <ul>
          <li>Provide and operate the SAT preparation service</li>
          <li>Track your learning progress and generate score analytics</li>
          <li>
            Enable teachers and administrators to monitor student performance within their groups
          </li>
          <li>
            Send transactional emails (password reset, score reports) — no marketing without
            consent
          </li>
          <li>Improve the platform by analysing aggregated, anonymised usage patterns</li>
          <li>
            Measure which of our Facebook and Instagram ads bring new visitors and registrations
            (see "Advertising measurement" in Section 3)
          </li>
          <li>Investigate and prevent abuse, fraud, or security incidents</li>
        </ul>
      </div>
    </section>

    <section>
      <h2>3. Sharing Your Information</h2>
      <div>
        <p>
          We do <strong>not</strong> sell your personal data. We share data only in these limited
          circumstances:
        </p>
        <ul>
          <li>
            <strong>Your teacher or learning center.</strong> If you join a teacher group or class,
            that teacher and their organization's administrators can see your scores and progress
            for that group.
          </li>
          <li>
            <strong>Service providers.</strong> We use third-party services for hosting,
            email delivery, and payment processing. These providers access data only as necessary
            to perform services for us and are bound by confidentiality obligations.
          </li>
          <li>
            <strong>Advertising measurement.</strong> Our public pages — the home page, sign-in,
            registration, the trial test catalogue, this policy and the return policy — use the
            Meta Pixel, a tool from Meta Platforms, Inc., the company behind Facebook and Instagram.
            When you open one of these pages, your browser sends Meta the page address, your IP
            address, browser and device details, and an identifier kept in a cookie; it also tells
            Meta when you create an account. This shows us which of our ads brought you to us, and
            Meta may link it to your Facebook or Instagram account under its own privacy policy.
            The pixel does not run inside your account, during practice tests or on
            password-reset pages, and we never send Meta your name, email address, phone number,
            scores or answers. You can block it with your browser's privacy settings or an ad
            blocker, and choose how Meta uses it in your Facebook or Instagram ad preferences;
            the platform works the same either way. We use no other advertising or analytics
            trackers.
          </li>
          <li>
            <strong>AI tutoring.</strong> When you ask the in-app AI assistant for help, your
            message and the text of the question you are working on are sent to Groq, Inc., an AI
            provider in the United States, so it can answer. We do not send anything that
            identifies you: no name, no email address, no phone number and no account number.
            Groq's handling of that text is governed by its own privacy policy. If you would
            rather this did not happen, do not use the AI assistant — every other part of the
            service works without it.
          </li>
          <li>
            <strong>Legal requirements.</strong> We may disclose information if required by law or
            to protect the rights and safety of our users or the public.
          </li>
        </ul>
      </div>
    </section>

    <section>
      <h2>4. Data Retention</h2>
      <div>
        <p>
          We retain your account data for as long as your account is active. Learning records are
          kept to maintain your progress history. You may request deletion at any time (see Section
          6). After account deletion, we purge personal data within 30 days, except where retention
          is required by law.
        </p>
      </div>
    </section>

    <section>
      <h2>5. Security</h2>
      <div>
        <p>
          Passwords are stored as bcrypt hashes and are never readable by us. API access is secured
          with short-lived JWT tokens. Data is transmitted over HTTPS. No system is perfectly
          secure, but we apply industry-standard practices to protect your information.
        </p>
      </div>
    </section>

    <section>
      <h2>6. Your Rights</h2>
      <div>
        <p>You may at any time:</p>
        <ul>
          <li><strong>Access</strong> the personal data we hold about you</li>
          <li><strong>Correct</strong> inaccurate information via your profile settings</li>
          <li><strong>Delete</strong> your account and associated data by contacting us</li>
          <li>
            <strong>Export</strong> your learning history — contact us and we will provide a data
            export
          </li>
        </ul>
        <p>
          To exercise any of these rights, email us at
          <a href="mailto:azizbekhahahaha&#64;gmail.com">azizbekhahahaha&#64;gmail.com</a>. We will
          respond within 14 days.
        </p>
      </div>
    </section>

    <section>
      <h2>7. Children's Privacy</h2>
      <div>
        <p>
          Our service is intended for students aged 13 and older. We do not knowingly collect
          personal information from children under 13. If you believe a child under 13 has provided
          us with personal data, please contact us immediately and we will delete it.
        </p>
      </div>
    </section>

    <section>
      <h2>8. Third-Party Links</h2>
      <div>
        <p>
          The platform may embed third-party content (such as YouTube videos for lessons or the
          Desmos calculator). Those services are governed by their own privacy policies. We
          recommend reviewing them separately.
        </p>
      </div>
    </section>

    <section>
      <h2>9. Changes to This Policy</h2>
      <div>
        <p>
          We may update this policy as the service evolves. When we make material changes, we will
          update the "Last updated" date at the top of this page. Continued use of the service
          after changes constitutes acceptance of the revised policy.
        </p>
      </div>
    </section>

    <section>
      <h2>10. Contact Us</h2>
      <div>
        <p>If you have questions or concerns about this Privacy Policy, please contact:</p>
        <div class="contact-card">
          <strong>SAT Ecosystem</strong><br />
          Email:
          <a href="mailto:azizbekhahahaha&#64;gmail.com">azizbekhahahaha&#64;gmail.com</a>
        </div>
      </div>
    </section>
  `,
})
export class PrivacyPage {}
