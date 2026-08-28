import * as vscode from 'vscode';
import { PhpDebugSession } from './phpDebugSession';

export class PhpDebugAdapterFactory implements vscode.DebugAdapterDescriptorFactory {
	createDebugAdapterDescriptor(): vscode.ProviderResult<vscode.DebugAdapterDescriptor> {
		return new vscode.DebugAdapterInlineImplementation(new PhpDebugSession() as unknown as vscode.DebugAdapter);
	}
}

export class PhpDebugConfigurationProvider implements vscode.DebugConfigurationProvider {
	resolveDebugConfiguration(
		_folder: vscode.WorkspaceFolder | undefined,
		config: vscode.DebugConfiguration
	): vscode.ProviderResult<vscode.DebugConfiguration> {
		if (!config.type && !config.request && !config.name) {
			// Empty launch.json: default to "attach & listen", the common Xdebug workflow.
			config.type = 'php-toolkit';
			config.name = 'Listen for Xdebug';
			config.request = 'attach';
			config.port = 9003;
		}
		config.port = config.port ?? 9003;
		return config;
	}
}
