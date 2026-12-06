'use client';

// A row's actions (M3-F04): Edit and Delete, through the one sheet and
// confirmation owned by AddTransactionProvider. A transfer's Edit is shown
// disabled with the reason, not hidden, so the rule is discoverable: the
// update action refuses a transfer leg (M3-B07).

import { MoreHorizontalIcon } from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { TransactionListItem } from '@/lib/core/types';

import { useAddTransaction } from './add-transaction-provider';
import { titleOf } from './transaction-row';

export function TransactionRowActions({ item }: { item: TransactionListItem }) {
  const sheet = useAddTransaction();
  if (!sheet) return null;
  const isTransfer = item.type === 'transfer';
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-11 shrink-0"
          aria-label={`Actions for ${titleOf(item)}`}
        >
          <MoreHorizontalIcon aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem
          disabled={isTransfer}
          onSelect={() => {
            sheet.edit(item);
          }}
        >
          {isTransfer ? (
            <span className="flex flex-col">
              Edit
              <span className="text-xs text-muted-foreground">
                Transfers can’t be edited. Delete it and record it again.
              </span>
            </span>
          ) : (
            'Edit'
          )}
        </DropdownMenuItem>
        <DropdownMenuItem
          variant="destructive"
          onSelect={() => {
            sheet.remove(item);
          }}
        >
          {isTransfer ? 'Delete transfer' : 'Delete'}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
