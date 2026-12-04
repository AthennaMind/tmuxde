import type { ComponentPropsWithoutRef, Ref } from "react";
import { controlFrame } from "./controlStyles";
import { cx } from "./cx";

type NativeTextArea = Omit<ComponentPropsWithoutRef<"textarea">, "className" | "children">;

export interface TextAreaProps extends NativeTextArea {
  /** Layout only: margin or width of the field. */
  className?: string;
  ref?: Ref<HTMLTextAreaElement>;
}

/**
 * A text field of several lines, framed like TextInput, in the chrome
 * face. Label it with aria-label or a Field. Phones get 16px text so iOS
 * does not zoom.
 */
export function TextArea({ className, ref, ...textarea }: TextAreaProps) {
  return (
    <div className={cx("flex min-w-0", className)}>
      <textarea
        {...textarea}
        ref={ref}
        className={cx(controlFrame, "min-h-16 resize-y py-2 text-base leading-5 md:text-ui-md")}
      />
    </div>
  );
}
