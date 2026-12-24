import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ALGORAND_ASSETS,
  buildAlgorandPayUri,
  encodeAlgorandAddress,
} from "../packages/core/src/index.js";
import {
  AlgorandPayButton,
  AlgorandPayModal,
  buildWalletDeepLinks,
} from "../packages/react/src/index.js";

const MERCHANT_ADDR = encodeAlgorandAddress(new Uint8Array(32).fill(0x55));

describe("@frynetworks/algorand-pay-react — Deep Links, Checkout Button, QR Modal", () => {
  it("builds valid deep links for Pera, Defly, Lute, and Kibisis", () => {
    const uri = buildAlgorandPayUri({
      scheme: "algorand",
      recipient: MERCHANT_ADDR,
      amount: 100_000_000n,
      assetId: ALGORAND_ASSETS.USDC.assetId,
      reference: "ref_react_123456",
      label: "Fry Store",
    });

    const links = buildWalletDeepLinks(uri);
    expect(links.pera).toMatch(/^perawallet:\/\//);
    expect(links.defly).toMatch(/^defly:\/\//);
    expect(links.lute).toMatch(/^https:\/\/lute\.app\//);
    expect(links.kibisis).toMatch(/^kibisis:\/\//);
    expect(links.universal).toBe(uri);
  });

  it("renders AlgorandPayButton and AlgorandPayModal with QR SVG, wallet deep links, and status", () => {
    const uri = buildAlgorandPayUri({
      scheme: "algorandpay",
      recipient: MERCHANT_ADDR,
      amount: 250_000_000n,
      assetId: ALGORAND_ASSETS.USDC.assetId,
      reference: "ref_modal_abcdef12",
      label: "Fry Networks Store",
    });

    const btnHtml = renderToStaticMarkup(
      React.createElement(AlgorandPayButton, {
        label: "Pay with Algorand Pay",
        onClick: () => {},
      }),
    );
    expect(btnHtml).toContain("Pay with Algorand Pay");

    const modalHtml = renderToStaticMarkup(
      React.createElement(AlgorandPayModal, {
        open: true,
        uri,
        qrSvg: '<svg data-testid="qr"></svg>',
        amountDisplay: "250.00",
        assetSymbol: "USDC",
        status: "PENDING_PAYMENT",
        expiresAt: "2027-01-01T00:00:00.000Z",
        onClose: () => {},
      }),
    );
    expect(modalHtml).toContain("250.00");
    expect(modalHtml).toContain("USDC");
    expect(modalHtml).toContain("Pera");
    expect(modalHtml).toContain("Defly");
    expect(modalHtml).toContain("Lute");
    expect(modalHtml).toContain("Kibisis");
    expect(modalHtml).toContain("perawallet://");
    expect(modalHtml).toContain("defly://");
    expect(modalHtml).toContain("https://lute.app/");
    expect(modalHtml).toContain("kibisis://");
    expect(modalHtml).toContain("PENDING_PAYMENT");
    // M3 / CRITICAL-4: qrSvg rendered safely as <img src="data:image/svg+xml;charset=utf-8,...">, NEVER raw HTML
    expect(modalHtml).toContain('src="data:image/svg+xml;charset=utf-8,');

    // XSS payload in qrSvg must NOT render raw <script> tags
    const xssHtml = renderToStaticMarkup(
      React.createElement(AlgorandPayModal, {
        open: true,
        uri,
        qrSvg: '<svg><script>alert(1)</script></svg>',
        amountDisplay: "250.00",
        assetSymbol: "USDC",
        status: "PENDING_PAYMENT",
        onClose: () => {},
      }),
    );
    expect(xssHtml).not.toContain("<script>");

    // Deep link builder rejects non-algorand/algorandpay schemes
    expect(() => buildWalletDeepLinks("javascript:alert(1)")).toThrow();
    expect(() => buildWalletDeepLinks("https://evil.example.com")).toThrow();
  });
});
