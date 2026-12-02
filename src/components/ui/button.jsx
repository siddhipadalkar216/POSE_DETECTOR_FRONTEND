import { cn } from '@/lib/utils';

const variants = {
  default: 'ui-button-default',
  destructive: 'ui-button-destructive',
  outline: 'ui-button-outline',
  secondary: 'ui-button-secondary',
  ghost: 'ui-button-ghost',
  link: 'ui-button-link',
};

const sizes = {
  default: 'ui-button-size-default',
  sm: 'ui-button-size-sm',
  lg: 'ui-button-size-lg',
  icon: 'ui-button-size-icon',
};

export function Button({ className = '', variant = 'default', size = 'default', type = 'button', ...props }) {
  const variantClass = variants[variant] || variants.default;
  const sizeClass = sizes[size] || sizes.default;
  return (
    <button
      data-slot="button"
      type={type}
      className={cn('ui-button', variantClass, sizeClass, className)}
      {...props}
    />
  );
}
import { cn } from '@/lib/utils';

