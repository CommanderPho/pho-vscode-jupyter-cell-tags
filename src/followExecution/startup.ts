import * as vscode from 'vscode';
import { activateFollowExecution } from './followExecution';

export function activateFollowExecutionModule(context: vscode.ExtensionContext): void {
	activateFollowExecution(context);
}
