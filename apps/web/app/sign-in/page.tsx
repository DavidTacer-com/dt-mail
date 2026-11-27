import { Suspense } from "react";
import { SignIn } from "../_components/SignIn";

export default function SignInPage() {
  // useSearchParams needs a Suspense boundary in a prerendered page.
  return (
    <Suspense>
      <SignIn />
    </Suspense>
  );
}
