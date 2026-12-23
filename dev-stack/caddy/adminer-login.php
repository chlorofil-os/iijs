<?php
/**
 * Adminer auto-login for the dev database.
 *
 * A login form between a developer and their own throwaway dev database is pure
 * friction, and the friction has a cost that is not obvious: people route around
 * it by running ad-hoc SQL as root in a shell, where there is no query history,
 * no result grid, and nothing stopping a missing WHERE clause.
 *
 * Credentials come from the environment the container was started with, so this
 * file contains no secrets and is safe to commit. It only ever works against the
 * stack's own database container.
 */
class CalcDevAutoLogin extends Adminer\Plugin
{
    function credentials()
    {
        return [
            getenv('ADMINER_DEFAULT_SERVER') ?: 'postgres',
            getenv('DB_USER') ?: '',
            getenv('DB_PASSWORD') ?: '',
        ];
    }

    function login($login, $password)
    {
        return true;
    }

    function database()
    {
        return getenv('DB_NAME') ?: null;
    }

    // Replaces the whole login form with hidden fields that submit themselves, so
    // opening the Adminer URL lands inside the database with no click. Adminer
    // writes the CSRF token after this hook returns, so the submit waits for
    // DOMContentLoaded; submitting while the form is half parsed would post
    // without it. The sessionStorage flag allows one automatic attempt per tab:
    // without it a failed login (database down) would reload and resubmit in a
    // tight loop, and logging out would sign straight back in.
    function loginForm()
    {
        $e = fn ($v) => htmlspecialchars((string) $v, ENT_QUOTES);
        $fields = [
            'driver' => 'pgsql',
            'server' => getenv('ADMINER_DEFAULT_SERVER') ?: 'postgres',
            'username' => getenv('DB_USER') ?: '',
            'password' => '',
            'db' => getenv('DB_NAME') ?: '',
        ];
        foreach ($fields as $name => $value) {
            echo "<input type='hidden' name='auth[" . $e($name) . "]' value='" . $e($value) . "'>\n";
        }
        echo "<noscript><input type='submit' value='Login'></noscript>\n";
        // Adminer's CSP carries a nonce and 'strict-dynamic', which makes browsers
        // ignore 'unsafe-inline': a bare <script> is blocked and the page just sits
        // on the login form. Its own script() helper adds the nonce.
        echo \Adminer\script(
            "document.addEventListener('DOMContentLoaded', function () {"
            . "var f = document.querySelector('input[name=\"auth[driver]\"]').form;"
            . "if (sessionStorage.getItem('dev-autologin')) return;"
            . "sessionStorage.setItem('dev-autologin', '1'); f.submit();"
            . "});",
            "\n"
        );
        return true;
    }
}

// plugins-enabled/*.php are require()d and must return the plugin instance.
return new CalcDevAutoLogin;
