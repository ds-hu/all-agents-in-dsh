/**
 * The one module that reaches into DSH's own React atom package.
 *
 * Everything the browser half renders should look and behave like the rest of
 * DSH. The 0.3 client ships those atoms as `@deepseek-ai/dsh-client-ui-primitives/client`,
 * a Cordis-free React package loaded immediately by the Web shell. Keeping the
 * import behind this file buys two things:
 *
 * * **One upgrade surface.** When the atoms change, this module changes, not
 *   twenty surfaces.
 * * **A single declared external.** `tsdown` marks the exact request as
 *   external and the client manifest lists it, so the bundle resolves DSH's
 *   copy at runtime instead of shipping a second React tree.
 *
 * The named re-exports are deliberately the subset the plugin uses. Adding a
 * primitive here is an explicit decision to adopt DSH's interaction and token
 * model for that control.
 *
 * @module all-agents-in-dsh/client/ui/dsh-ui
 */

export {
  Button,
  Checkbox,
  DisclosureRow,
  HoverCard,
  IconLayersOutlineRegular,
  Input,
  Modal,
  RiskConfirmation,
  SegmentedControl,
  SettingsForm,
  SettingsFormModel,
  SettingsSecretField,
  SettingsValueField,
  StateDot,
  Switch,
  TerminalBlock,
  Tooltip,
  settingsNumberField,
  settingsTextField,
} from '@deepseek-ai/dsh-client-ui-primitives/client'

export type {
  ButtonVariant,
  DisclosureRowProps,
  RiskConfirmationProps,
  SegmentedControlOption,
  SettingsFieldProps,
  SettingsFieldSpec,
  SettingsFieldState,
  SettingsFormLabels,
  SettingsFormModel as SettingsFormModelType,
  SettingsFormProps,
  SettingsSecretSpec,
  StateDotState,
  TerminalBlockLabels,
  TerminalBlockProps,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
