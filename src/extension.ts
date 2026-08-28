import * as vscode from 'vscode';
import { PhpLinter } from './linter';
import { registerGenerateAllDocBlocksCommand, registerGenerateDocBlockCommand, registerPhpDocAutoTrigger } from './phpdoc';
import { NamespaceIndex } from './namespaceIndex';
import {
	registerImportAllCommand,
	registerImportClassCommand,
	registerImportCodeActionProvider,
	registerSortUsesCommand
} from './namespaceResolver';
import { PhpDebugAdapterFactory, PhpDebugConfigurationProvider } from './debug/debugAdapterFactory';
import { PhpUnitTestProvider } from './phpunit/testController';
import { PhpcsProvider } from './analyzers/phpcs';
import { PhpstanProvider } from './analyzers/phpstan';
import { PhpCsFixerFormatter } from './phpCsFixer';
import { registerComposerRequireCommand, registerComposerRunScriptCommand } from './composerHelpers';
import { Psr4Checker, registerPsr4QuickFix } from './psr4Checker';
import {
	registerGenerateAccessorsCommand,
	registerGenerateConstructorCommand,
	registerImplementMissingMethodsCommand
} from './refactor/generators';
import { ClassDefinitionProvider, ClassHoverProvider } from './namespaceNavigation';
import { registerNewClassCommand } from './newClassCommand';
import { PhpDocumentSymbolProvider } from './documentSymbols';
import { ClassReferenceProvider } from './findReferences';
import { registerExtractInterfaceCommand } from './refactor/extractInterface';
import { ClassRenameProvider } from './renameClass';
import { AutoImportCompletionProvider } from './autoImportCompletion';
import { ComposerPackageCompletionProvider } from './composerPackageCompletion';
import { registerConsoleCommand } from './consoleRunner';
import { EnvChecker } from './envChecker';
import { registerToggleStrictTypesCommand } from './toggleStrictTypes';
import { registerOpenProfileCommand, registerProfileScriptCommand } from './profiler/profilerCommands';

export function activate(context: vscode.ExtensionContext): void {
	const linter = new PhpLinter();
	context.subscriptions.push(linter);

	context.subscriptions.push(
		vscode.commands.registerCommand('phptoolkit.lintFile', () => {
			const editor = vscode.window.activeTextEditor;
			if (editor && editor.document.languageId === 'php') {
				void linter.lint(editor.document);
			}
		})
	);

	context.subscriptions.push(registerGenerateDocBlockCommand());
	context.subscriptions.push(registerPhpDocAutoTrigger());

	const namespaceIndex = new NamespaceIndex();
	context.subscriptions.push(namespaceIndex);
	context.subscriptions.push(registerImportClassCommand(namespaceIndex));
	context.subscriptions.push(registerImportAllCommand(namespaceIndex));
	context.subscriptions.push(registerSortUsesCommand());
	context.subscriptions.push(registerImportCodeActionProvider(namespaceIndex));

	context.subscriptions.push(
		vscode.debug.registerDebugAdapterDescriptorFactory('php-toolkit', new PhpDebugAdapterFactory())
	);
	context.subscriptions.push(
		vscode.debug.registerDebugConfigurationProvider('php-toolkit', new PhpDebugConfigurationProvider())
	);

	context.subscriptions.push(new PhpUnitTestProvider());

	context.subscriptions.push(new PhpcsProvider());
	context.subscriptions.push(new PhpstanProvider());
	context.subscriptions.push(vscode.languages.registerDocumentFormattingEditProvider('php', new PhpCsFixerFormatter()));

	context.subscriptions.push(registerComposerRunScriptCommand());
	context.subscriptions.push(registerComposerRequireCommand());

	context.subscriptions.push(new Psr4Checker());
	context.subscriptions.push(registerPsr4QuickFix());

	context.subscriptions.push(registerGenerateConstructorCommand());
	context.subscriptions.push(registerGenerateAccessorsCommand());
	context.subscriptions.push(registerImplementMissingMethodsCommand(namespaceIndex));

	context.subscriptions.push(vscode.languages.registerDefinitionProvider('php', new ClassDefinitionProvider(namespaceIndex)));
	context.subscriptions.push(vscode.languages.registerHoverProvider('php', new ClassHoverProvider(namespaceIndex)));
	context.subscriptions.push(registerNewClassCommand());

	context.subscriptions.push(vscode.languages.registerDocumentSymbolProvider('php', new PhpDocumentSymbolProvider()));
	context.subscriptions.push(vscode.languages.registerReferenceProvider('php', new ClassReferenceProvider()));
	context.subscriptions.push(registerExtractInterfaceCommand());

	context.subscriptions.push(vscode.languages.registerRenameProvider('php', new ClassRenameProvider()));
	context.subscriptions.push(vscode.languages.registerCompletionItemProvider('php', new AutoImportCompletionProvider(namespaceIndex)));
	context.subscriptions.push(
		vscode.languages.registerCompletionItemProvider({ pattern: '**/composer.json' }, new ComposerPackageCompletionProvider(), '/')
	);

	context.subscriptions.push(registerConsoleCommand());
	context.subscriptions.push(new EnvChecker());
	context.subscriptions.push(registerToggleStrictTypesCommand());
	context.subscriptions.push(registerGenerateAllDocBlocksCommand());

	context.subscriptions.push(registerOpenProfileCommand());
	context.subscriptions.push(registerProfileScriptCommand());
}

export function deactivate(): void {
	// Disposables registered via context.subscriptions handle cleanup.
}
