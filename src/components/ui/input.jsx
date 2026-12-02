import { cn } from '@/lib/utils';

export function Input({ className = '', type = 'text', ...props }) {
  return (
    <input
      data-slot="input"
      type={type}
      className={cn('ui-input', className)}
      {...props}
    />
  );
}
import { cn } from '@/lib/utils';

