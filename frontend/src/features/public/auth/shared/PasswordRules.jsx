import { Check, Circle } from 'lucide-react';
import { PASSWORD_RULES } from './passwordRules';

const PasswordRules = ({ password, id }) => (
  <ul id={id} className="mt-3 grid gap-1.5 text-sm" aria-live="polite">
    {PASSWORD_RULES.map((rule) => {
      const ok = rule.test(password);
      return (
        <li key={rule.label} className={`flex items-center gap-2 ${ok ? 'text-teal-700 dark:text-teal-300' : 'text-gray-500 dark:text-gray-400'}`}>
          {ok
            ? <Check className="w-4 h-4 shrink-0" aria-hidden="true" />
            : <Circle className="w-4 h-4 shrink-0" aria-hidden="true" />}
          <span>{rule.label}</span>
          <span className="sr-only">{ok ? '(done)' : '(not yet)'}</span>
        </li>
      );
    })}
  </ul>
);

export default PasswordRules;
