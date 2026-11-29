import { Component } from '@angular/core';
import { LEGAL_STYLES } from './legal.styles';

/** Port of frontend/src/pages/ReturnPolicyPage.tsx — `/return-policy`. Copy is verbatim. */
@Component({
  selector: 'app-return-policy-page',
  styles: [LEGAL_STYLES],
  template: `
    <div class="masthead">
      <div class="eyebrow">SAT Ecosystem</div>
      <h1>Return Policy</h1>
      <p class="dateline">Effective date: September 5, 2026</p>
    </div>

    <p>
      This Return Policy applies to physical books ("Books") sold by SAT Ecosystem ("we", "our", or
      "us") directly through our website, Telegram, or admin staff. It does not cover our digital
      subscription plans, which are governed separately (see cancellation terms shown at checkout).
    </p>

    <section>
      <h2>1. All Book Sales Are Final</h2>
      <div>
        <p>
          Because our Books are printed, low-cost educational materials produced to order in small
          batches, we do not accept returns or exchanges for a change of mind, and we do not offer
          refunds once a Book has been handed over or delivered. Please review the title, edition,
          and description carefully before ordering.
        </p>
      </div>
    </section>

    <section>
      <h2>2. Exceptions: Damaged, Defective, or Wrong Item</h2>
      <div>
        <p>We will replace a Book at no extra cost, or refund it if a replacement isn't possible, if:</p>
        <ul>
          <li>
            The Book arrived physically damaged (e.g. water damage, torn or missing pages) from
            printing or shipping, or
          </li>
          <li>You received the wrong title or edition due to our error.</li>
        </ul>
        <p>
          To request this, contact us within <strong>3 days</strong> of receiving the Book with your
          order details and a photo showing the issue. We'll arrange a replacement or refund once
          verified.
        </p>
      </div>
    </section>

    <section>
      <h2>3. How to Request a Replacement</h2>
      <div>
        <p>
          Message us on Telegram at
          <a href="https://t.me/satislomxonadmin" target="_blank" rel="noopener noreferrer">
            &#64;satislomxonadmin
          </a>
          or call <a href="tel:+998958280233">+998 95 828 02 33</a>. Include your order details
          (name, phone number used at order, and the book title) and, for damage/defect/wrong-item
          claims, a photo of the Book received.
        </p>
      </div>
    </section>

    <section>
      <h2>4. Digital Subscriptions</h2>
      <div>
        <p>
          Digital subscription plans (online practice tests, courses, and drills) are separate from
          Book sales and are not covered by this policy. Subscription payments are processed via
          Payme and are non-refundable once access has been granted, except where required by
          applicable law.
        </p>
      </div>
    </section>

    <section>
      <h2>5. Contact Us</h2>
      <div>
        <p>Questions about this policy can be sent to:</p>
        <div class="contact-card">
          <strong>SAT Ecosystem</strong><br />
          Telegram:
          <a href="https://t.me/satislomxonadmin" target="_blank" rel="noopener noreferrer">
            &#64;satislomxonadmin
          </a><br />
          Phone: <a href="tel:+998958280233">+998 95 828 02 33</a><br />
          Email: <a href="mailto:azizbekhahahaha&#64;gmail.com">azizbekhahahaha&#64;gmail.com</a>
        </div>
      </div>
    </section>
  `,
})
export class ReturnPolicyPage {}
