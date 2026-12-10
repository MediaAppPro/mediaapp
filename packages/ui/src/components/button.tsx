import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";

/*
 * Two shapes. A pill (`size="default"`) darkens on hover and moves down 1px
 * when pressed, and its icon shrinks a little. A round icon button
 * (`size="icon"`) grows on hover and shrinks when pressed. Both are 44px
 * high, the smallest target a finger hits reliably.
 */
const buttonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center rounded-full text-sm font-medium whitespace-nowrap ease-out select-none disabled:pointer-events-none disabled:opacity-50 aria-invalid:outline-2 aria-invalid:outline-offset-2 aria-invalid:outline-destructive [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default:
          "bg-primary font-semibold text-primary-foreground inset-shadow-rim",
        secondary:
          "bg-secondary text-secondary-foreground inset-shadow-rim in-data-highlight:bg-white/22 in-data-highlight:text-current in-data-highlight:inset-shadow-none in-[[data-slot=card]:not([data-highlight])]:bg-card",
        ghost: "text-foreground",
        destructive: "bg-destructive/10 text-destructive inset-shadow-rim",
        link: "text-foreground underline-offset-4 hover:underline",
      },
      size: {
        default:
          "min-block-11 gap-2 px-4 transition-[background-color,opacity,translate] [transition-duration:var(--transition-duration-base),var(--transition-duration-base),100ms] active:not-aria-[haspopup]:translate-y-px [&_svg]:transition-[scale] [&_svg]:duration-fast [&_svg]:ease-out active:[&_svg]:scale-90 [&_svg:not([class*='block-'])]:block-4.5 [&_svg:not([class*='block-'])]:inline-4.5",
        icon: "block-11 inline-11 transition-[scale,background-color] duration-fast hover:scale-110 active:scale-95 [&_svg:not([class*='block-'])]:block-5 [&_svg:not([class*='block-'])]:inline-5",
        // Only inside a card that is itself clickable: 32px is too small a
        // target on its own.
        "icon-sm":
          "block-8 inline-8 transition-[scale,background-color] duration-fast hover:scale-110 active:scale-95 [&_svg:not([class*='block-'])]:block-4 [&_svg:not([class*='block-'])]:inline-4",
      },
    },
    compoundVariants: [
      { variant: "default", size: "default", className: "hover:opacity-90" },
      {
        variant: "secondary",
        size: "default",
        className: "hover:bg-block aria-expanded:bg-block",
      },
      {
        variant: "ghost",
        size: "default",
        className: "hover:bg-block aria-expanded:bg-block",
      },
      {
        variant: "destructive",
        size: "default",
        className: "hover:bg-destructive/20",
      },
    ],
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

function Button({
  className,
  variant = "default",
  size = "default",
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof buttonVariants>) {
  return (
    <ButtonPrimitive
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button, buttonVariants };
