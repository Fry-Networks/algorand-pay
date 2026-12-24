import React, { useState } from "react";
import { buildWalletDeepLinks } from "./deepLinks.js";
import type { AlgorandPaySessionStatus } from "./hooks.js";

export interface AlgorandPayModalProps {
  open: boolean;
  uri: string;
  qrSvg?: string;
  qrDataUrl?: string;
  amountDisplay: string;
  assetSymbol: string;
  status: AlgorandPaySessionStatus;
  txId?: string | null;
  expiresAt?: string;
  onClose: () => void;
  onCheckNow?: () => void;
}

export function AlgorandPayModal({
  open,
  uri,
  qrSvg,
  qrDataUrl,
  amountDisplay,
  assetSymbol,
  status,
  txId,
  expiresAt,
  onClose,
  onCheckNow,
}: AlgorandPayModalProps): React.ReactElement | null {
  const [copied, setCopied] = useState(false);

  if (!open) return null;

  const links = buildWalletDeepLinks(uri);

  const handleCopy = async () => {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard) {
        await navigator.clipboard.writeText(uri);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }
    } catch {
      // clipboard unavailable
    }
  };

  return (
    <div
      className="algopay-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Algorand Pay Checkout"
      data-testid="algorand-pay-modal"
    >
      <div className="algopay-modal-card">
        <header className="algopay-modal-header">
          <strong>Algorand Pay</strong>
          <span className={`algopay-status algopay-status-${status.toLowerCase()}`}>
            {status}
          </span>
          <button
            type="button"
            className="algopay-close"
            aria-label="Close Algorand Pay modal"
            onClick={onClose}
          >
            &times;
          </button>
        </header>

        <div className="algopay-amount">
          <span>Send exact </span>
          <strong>
            {amountDisplay} {assetSymbol}
          </strong>
        </div>

        {expiresAt ? (
          <div className="algopay-expiry">Expires: {expiresAt}</div>
        ) : null}

        <div className="algopay-qr-box">
          {qrDataUrl ? (
            <img src={qrDataUrl} alt="Algorand Pay QR Code" width={280} height={280} />
          ) : qrSvg ? (
            <div
              className="algopay-qr-svg"
              aria-label="Algorand Pay QR Code"
              dangerouslySetInnerHTML={{ __html: qrSvg }}
            />
          ) : null}
        </div>

        <div className="algopay-wallet-links" role="group" aria-label="Open in Algorand Wallet">
          <a href={links.pera} className="algopay-wallet-link">
            Pera Wallet
          </a>
          <a href={links.defly} className="algopay-wallet-link">
            Defly Wallet
          </a>
          <a href={links.lute} className="algopay-wallet-link" target="_blank" rel="noopener noreferrer">
            Lute Wallet
          </a>
          <a href={links.kibisis} className="algopay-wallet-link">
            Kibisis
          </a>
        </div>

        <div className="algopay-actions">
          <button type="button" className="algopay-copy-btn" onClick={handleCopy}>
            {copied ? "Copied URI" : "Copy Algorand Pay URI"}
          </button>
          {onCheckNow ? (
            <button type="button" className="algopay-check-btn" onClick={onCheckNow}>
              Check Confirmation
            </button>
          ) : null}
        </div>

        {txId ? (
          <div className="algopay-txid">
            <span>Confirmed TxID: </span>
            <code>{txId}</code>
          </div>
        ) : null}
      </div>
    </div>
  );
}
