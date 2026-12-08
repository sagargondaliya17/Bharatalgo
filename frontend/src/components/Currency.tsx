import React from 'react';
import { IndianRupee } from 'lucide-react';

interface RupeeProps {
  amount?: number | string;
  className?: string;
  iconClassName?: string;
  showPlusSign?: boolean;
}

export function formatINR(
  amount?: number | string,
  fractionDigits: number = 2
): string {
  if (amount === undefined || amount === null) return '';
  if (typeof amount === 'string') return amount;
  return Math.abs(amount).toLocaleString('en-IN', {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  });
}

export const Rupee: React.FC<RupeeProps> = ({
  amount,
  className = '',
  iconClassName = 'w-3 h-3 inline -mt-0.5 mr-0.5',
  showPlusSign = false,
}) => {
  const isPositive = typeof amount === 'number' && amount > 0;
  const isNegative = typeof amount === 'number' && amount < 0;

  const formattedAmount =
    typeof amount === 'number'
      ? formatINR(amount, 2)
      : amount;

  return (
    <span className={`inline-flex items-center tabular-nums font-mono ${className}`}>
      {showPlusSign && isPositive && '+'}
      {isNegative && '-'}
      <IndianRupee className={iconClassName} aria-hidden="true" />
      {formattedAmount !== undefined ? formattedAmount : null}
    </span>
  );
};
