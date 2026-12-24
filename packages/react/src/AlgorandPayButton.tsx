import React from "react";

export interface AlgorandPayButtonProps {
  label?: string;
  disabled?: boolean;
  loading?: boolean;
  className?: string;
  onClick: () => void;
}

export function AlgorandPayButton({
  label = "Pay with Algorand Pay",
  disabled = false,
  loading = false,
  className = "",
  onClick,
}: AlgorandPayButtonProps): React.ReactElement {
  return (
    <button
      type="button"
      className={`algopay-btn ${className}`.trim()}
      disabled={disabled || loading}
      aria-busy={loading}
      data-testid="algorand-pay-button"
      onClick={onClick}
    >
      {loading ? "Preparing Algorand Pay..." : label}
    </button>
  );
}
